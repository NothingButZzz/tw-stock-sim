"""產生靜態網站（給 GitHub Actions 跑，也可以在自己電腦跑來預覽）。

用法：
  python site_build.py site     只更新報價、重新產生網站（market 同義）
  python site_build.py daily    推進帳本到最新交易日、AI 該選股就選（不產生網站）
  python site_build.py order    處理 GitHub issue 送來的下單指令（讀環境變數 ISSUE_*）
  python site_build.py lab      重新計算回測實驗室和猜漲跌題庫（比較久，每月一次）
預覽：python site_build.py site && python -m http.server -d _site 8050
"""
import datetime as dt
import json
import os
import re
import shutil
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

import backtest
import config as C
import data
import engine
from ledger import name_of

ROOT = Path(__file__).parent
SRC, OUT, SITE_DATA = ROOT / "site", ROOT / "_site", ROOT / "site_data"
RESULT = ROOT / "_result.md"
REPO = os.environ.get("GITHUB_REPOSITORY", "NothingButZzz/tw-stock-sim")
HISTORY_START = "2005-01-01"


def write(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def all_codes(st):
    codes = list(C.UNIVERSE) + list(C.ETFS)
    for a in st["accounts"].values():
        codes += list(a["positions"]) + [o["code"] for o in a["pending"]] + [t["code"] for t in a["trades"]]
    return list(dict.fromkeys(codes))


# ---------------------------------------------------------------- 報價
def market_snapshot(st):
    codes = all_codes(st)
    syms = [data.yahoo_symbol(c) for c in codes]
    d = yf.download(syms + ["^TWII"], period="7d", interval="1d", auto_adjust=False,
                    progress=False, group_by="column", multi_level_index=True)["Close"]
    quotes = []
    for s in syms + ["^TWII"]:
        col = d[s].dropna() if s in d else pd.Series(dtype=float)
        if len(col) < 2:
            continue
        code = "TAIEX" if s == "^TWII" else s.split(".")[0]
        last, prev = float(col.iloc[-1]), float(col.iloc[-2])
        quotes.append({"code": code, "name": "加權指數" if code == "TAIEX" else name_of(code),
                       "price": round(last, 2), "chg": round(last - prev, 2), "pct": round(last / prev - 1, 4),
                       "date": col.index[-1].strftime("%Y-%m-%d"),
                       "kind": "index" if code == "TAIEX" else ("etf" if code in C.ETFS else
                                                                ("stock" if code in C.UNIVERSE else "other"))})
    intraday = []
    try:
        h = yf.Ticker("^TWII").history(period="5d", interval="5m")
        if not h.empty:
            h.index = h.index.tz_convert("Asia/Taipei")
            h = h[h.index.date == h.index[-1].date()]
            intraday = [{"t": i.strftime("%H:%M"), "v": round(float(v), 2)} for i, v in h["Close"].items()]
    except Exception as e:
        print("盤中資料失敗：", e)
    return {"quotes": quotes, "intraday": intraday, "fetched": engine.now_str()}


def history(st):
    """長期股價（已還原分割、未含股利），讓網頁可以縮放看好幾年的線。"""
    codes = all_codes(st)
    syms = [data.yahoo_symbol(c) for c in codes]
    d = yf.download(syms, start=HISTORY_START, auto_adjust=False, progress=False,
                    group_by="column", multi_level_index=True)
    px = {f: d[f].copy() for f in ("Open", "Close")}
    for f in px:
        px[f].columns = [s.split(".")[0] for s in px[f].columns]
        px[f].index = data._strip_tz(px[f].index)
        px[f] = data.drop_unfinished_today(px[f])
    data._fix_unadjusted_splits(px)
    out = {}
    for c in px["Close"].columns:
        s = px["Close"][c].dropna()
        out[c] = {"d": [x.strftime("%Y-%m-%d") for x in s.index], "c": [round(float(v), 2) for v in s.values]}
    t = yf.Ticker("^TWII").history(period="max", auto_adjust=False)["Close"].dropna()
    t.index = data._strip_tz(t.index)
    t = t[t.index >= HISTORY_START]
    out["TAIEX"] = {"d": [x.strftime("%Y-%m-%d") for x in t.index], "c": [round(float(v), 2) for v in t.values]}
    return out


def account_view(st, prices):
    out = {}
    for key, a in st["accounts"].items():
        pos = []
        for c, sh in a["positions"].items():
            px = prices.get(c) or 0
            cost = a["cost"][c]
            pos.append({"code": c, "name": name_of(c), "shares": sh, "price": px, "cost": round(cost, 2),
                        "value": round(sh * px), "pnl": round(sh * (px - cost)),
                        "pnl_pct": round(px / cost - 1, 4) if cost else 0})
        value = a["cash"] + sum(p["value"] for p in pos)
        out[key] = {"label": engine.ACCOUNTS.get(key, a["label"]), "joined": a.get("joined"),
                    "cash": round(a["cash"]), "value": round(value),
                    "pnl": round(value - C.START_CASH), "pnl_pct": round(value / C.START_CASH - 1, 4),
                    "positions": sorted(pos, key=lambda p: -p["value"]),
                    "pending": [{**o, "name": name_of(o["code"])} for o in a["pending"]],
                    "trades": a["trades"][::-1], "income": a["income"][::-1], "equity": a["equity"]}
    return out


# ---------------------------------------------------------------- 產生網站
def check_player_gate():
    """玩家的 GitHub 帳號要同時寫在 sim.yml 的 if 名單裡，不然他開的 issue 根本不會觸發下單。"""
    wf = (ROOT / ".github" / "workflows" / "sim.yml").read_text(encoding="utf-8")
    for k, p in C.PLAYERS.items():
        if p.get("github") and f'"{p["github"]}"' not in wf:
            print(f"::warning::玩家 {k} 的 GitHub 帳號 {p['github']} 不在 sim.yml 的 if 名單裡，他送的單不會被處理")


def build_site(with_history=True):
    check_player_gate()
    st = engine.get_state()
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(SRC, OUT)
    (OUT / "data").mkdir(parents=True, exist_ok=True)
    for f in SITE_DATA.glob("*.json"):
        shutil.copy(f, OUT / "data" / f.name)
    mk = market_snapshot(st)
    write(OUT / "data" / "market.json", mk)
    prices = {q["code"]: q["price"] for q in mk["quotes"]}
    days_left = None if st["ai"]["days_since_rebalance"] is None else \
        max(0, C.AI_REBALANCE_DAYS - st["ai"]["days_since_rebalance"])
    write(OUT / "data" / "site.json", {
        "accounts": account_view(st, prices), "ai": st["ai"], "status": st["status"],
        "start_date": st["start_date"], "last_processed": st["last_processed"],
        "built": engine.now_str(), "repo": REPO,
        "players": [{"key": k, "label": p["label"], "short": p.get("short") or p["label"], "github": p.get("github")}
                    for k, p in C.PLAYERS.items()],
        "config": {"start_cash": C.START_CASH, "top_n": C.AI_TOP_N, "rebalance": C.AI_REBALANCE_DAYS,
                   "benchmark": C.BENCHMARK, "discount": C.COMMISSION_DISCOUNT,
                   "commission": C.COMMISSION_RATE, "min_fee": C.COMMISSION_MIN,
                   "tax_stock": C.TAX_STOCK, "tax_etf": C.TAX_ETF, "days_to_rebalance": days_left,
                   "train_start": C.AI_TRAIN_START},
        "names": {**C.UNIVERSE, **C.ETFS}, "sectors": sectors_checked()})
    if with_history:
        for code, h in history(st).items():
            write(OUT / "data" / "history" / f"{code}.json", h)
    print("網站已產生：", OUT)


def sectors_checked():
    """產業分類必須涵蓋整個股票池，而且不能重複。"""
    flat = [c for codes in C.SECTORS.values() for c in codes]
    missing = set(C.UNIVERSE) - set(flat)
    assert not missing, f"這些股票沒有產業分類：{sorted(missing)}"
    assert len(flat) == len(set(flat)), "有股票被分到兩個產業"
    return C.SECTORS


# ---------------------------------------------------------------- 定期定額試算資料
def build_dca():
    """每個月第一個交易日的「還原權值」收盤價（含股利再投入），給網頁算定期定額。"""
    px = data.adjusted_prices(C.DCA_ETFS, start="2003-01-01")["Close"]
    out = {}
    for code in C.DCA_ETFS:
        s = px[code].dropna()
        worst = s.pct_change().abs().max()
        assert worst < 0.35, f"{code} 有異常單日變動 {worst:.0%}，股票分割可能沒還原"
        monthly = s.groupby(s.index.to_period("M")).head(1)  # 每月第一個交易日
        out[code] = {"name": name_of(code), "d": [d.strftime("%Y-%m-%d") for d in monthly.index],
                     "p": [round(float(v), 4) for v in monthly.values],
                     "last_d": s.index[-1].strftime("%Y-%m-%d"), "last_p": round(float(s.iloc[-1]), 4)}
    SITE_DATA.mkdir(exist_ok=True)
    write(SITE_DATA / "dca.json", {"generated": engine.now_str(), "funds": out,
                                   "fee": {"rate": C.COMMISSION_RATE, "discount": C.COMMISSION_DISCOUNT, "min": 1}})
    print("定期定額資料完成：", {k: (v["d"][0], len(v["d"])) for k, v in out.items()})


# ---------------------------------------------------------------- GitHub issue 下單
def order_rights(author, owner):
    """issue 作者可以動哪幾本存摺。擁有者：全部玩家；登記過的玩家：只有自己那本；其他人：沒有。"""
    a = (author or "").strip().lower()
    if a and a == (owner or "").strip().lower():
        return True, list(C.PLAYERS)
    mine = [k for k, p in C.PLAYERS.items() if p.get("github") and p["github"].lower() == a]
    return False, mine


def issue_time():
    """下單時間 = issue 開出來的時間（GitHub 給的 UTC 時間，使用者改不了）；沒有就用現在。
    Actions 排隊慢幾分鐘也不會讓人吃虧，而且那時候當天的開盤／收盤價還沒出來。"""
    s = os.environ.get("ISSUE_CREATED", "").strip()
    if not s:
        return None
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(data.TPE)


def handle_order():
    author, owner = os.environ.get("ISSUE_AUTHOR", ""), os.environ.get("REPO_OWNER", "")
    body = os.environ.get("ISSUE_BODY", "")
    is_owner, allowed = order_rights(author, owner)
    if not allowed:
        RESULT.write_text("只有 repo 擁有者和登記過的玩家可以下單，這個 issue 不處理。", encoding="utf-8")
        return False
    m = re.search(r"\{.*?\}", body, re.S)
    try:
        cmd = json.loads(m.group(0)) if m else None
        if not isinstance(cmd, dict):
            raise ValueError("找不到下單內容（要有一段 {...} 的 JSON）")
        act = cmd.get("action")
        if act in ("buy", "sell"):
            acct = str(cmd.get("account") or ("me" if is_owner else allowed[0]))
            if acct not in allowed:
                if is_owner:
                    raise ValueError(f"沒有這本玩家存摺：{acct}")
                raise ValueError(f"你只能幫自己的存摺（{C.PLAYERS[allowed[0]]['label']}）下單。"
                                 "請在網站「我的帳戶」上方切換到自己的存摺再送一次。")
            at = str(cmd.get("at") or "open")
            engine.update()  # 先把帳本推進到最新（例如賣出前確認持股）
            hint = engine.place_order(act, cmd.get("code", ""), cmd.get("shares", 0), cmd.get("note", ""),
                                      account=acct, at=at, when=issue_time())
            msg = (f"✅ 已收到「{C.PLAYERS[acct]['label']}」的預約單：{'買進' if act == 'buy' else '賣出'} "
                   f"{name_of(str(cmd['code']))}（{cmd['code']}）{int(cmd['shares']):,} 股。{hint}。")
        elif act == "cancel":
            oid = str(cmd.get("id", ""))
            if not re.fullmatch(r"[0-9a-f]{6,12}", oid):
                raise ValueError("預約單編號格式不對")
            acct = engine.cancel_order(oid, accounts=allowed)
            msg = f"✅ 已取消「{C.PLAYERS[acct]['label']}」的預約單 {oid}。"
        elif act == "ai":
            if not is_owner:
                raise ValueError("只有 repo 擁有者可以叫 AI 重新選股")
            engine.update(force_ai=True)
            st = engine.get_state()
            picks = [p["name"] for p in st["ai"]["picks"] if p["chosen"]]
            msg = "✅ AI 已重新選股：" + "、".join(picks)
        else:
            raise ValueError(f"不認得的指令：{act}")
        RESULT.write_text(msg + "\n\n網站幾分鐘後會更新。", encoding="utf-8")
        return True
    except Exception as e:
        RESULT.write_text(f"❌ 沒有處理：{e}", encoding="utf-8")
        return False


# ---------------------------------------------------------------- 回測實驗室 + 猜漲跌題庫
START_YEARS, TOP_NS, REBALANCES = (2016, 2018, 2020, 2022, 2024), (3, 5, 10, 20), (5, 20, 60)


def build_lab():
    close, open_, bench_c, bench_o = backtest.load_prices()
    runs, base, full_scores = {}, {}, None
    for ex in (0, 1):
        keep = [c for c in close.columns if not (ex and c in backtest.LATER_WINNERS)]
        cl, op = close[keep], open_[keep]
        print(f"walk-forward 訓練（{'拿掉後來的贏家' if ex else '全部'}，{len(keep)} 檔）…", flush=True)
        scores = backtest.walk_forward_scores(cl, bench_c, "2016-01-01")  # 每個股票池各自訓練
        if not ex:
            full_scores = scores
        for sy in START_YEARS:
            start = f"{sy}-01-01"
            for top in TOP_NS:
                for reb in REBALANCES:
                    ai, tc = backtest.simulate(cl, op, scores, start, top, reb)
                    wk = ai.resample("W").last().dropna()
                    runs[f"{sy}-{top}-{reb}-{ex}"] = {
                        "ai": [round(v) for v in wk.values], "fees": round(tc), "stats": backtest.stats(ai),
                        "yearly": [round(float(v), 4) for v in backtest.yearly(ai.to_frame()).iloc[:, 0]]}
            bench, ew = backtest.benchmarks(cl, bench_c, bench_o, ai.index)
            wb, we = bench.resample("W").last().dropna(), ew.resample("W").last().dropna()
            yb = backtest.yearly(bench.to_frame()).iloc[:, 0]
            base[f"{sy}-{ex}"] = {"dates": [d.strftime("%Y-%m-%d") for d in wb.index],
                                  "bench": [round(v) for v in wb.values], "ew": [round(v) for v in we.values],
                                  "stats_bench": backtest.stats(bench), "stats_ew": backtest.stats(ew),
                                  "years": [int(d.year) for d in yb.index],
                                  "yearly_bench": [round(float(v), 4) for v in yb.values]}
            print(f"  {sy} 完成", flush=True)
    SITE_DATA.mkdir(exist_ok=True)
    write(SITE_DATA / "lab.json", {"generated": engine.now_str(), "runs": runs, "base": base,
                                   "later_winners": [f"{name_of(c)}" for c in backtest.LATER_WINNERS]})
    write(SITE_DATA / "quiz.json", build_quiz(close, bench_c, full_scores))
    print("回測實驗室與題庫完成")


def build_quiz(close, bench, scores, n=240, seed=7):
    rng = np.random.default_rng(seed)
    ma20, ma60 = close.rolling(20).mean(), close.rolling(60).mean()
    r20, r60 = close.pct_change(20, fill_method=None), close.pct_change(60, fill_method=None)
    fwd = close.shift(-20) / close - 1
    bma60 = bench.rolling(60).mean()
    # 歷史經驗用的分組：站上季線？近三個月漲？大盤在季線上？
    above = (close > ma60).astype(int)
    mom = (r60 > 0).astype(int)
    mkt = (bench > bma60).astype(int)
    bucket = above * 4 + mom * 2 + pd.DataFrame({c: mkt for c in close.columns})
    pos = pd.DataFrame(np.tile(np.arange(len(close))[:, None], (1, close.shape[1])),
                       index=close.index, columns=close.columns)
    panel = pd.DataFrame({"b": bucket.stack(), "f": fwd.stack(), "p": pos.stack()}).dropna()
    pb, pf, pp = panel["b"].values.astype(int), panel["f"].values, panel["p"].values

    days = close.index
    lo = days.searchsorted(scores.index[0]) + 1
    hi = len(days) - 21
    qs = []
    while len(qs) < n:
        code = rng.choice(close.columns)
        i = int(rng.integers(max(lo, 200), hi))
        s = close[code]
        if s.iloc[i - 180:i + 21].isna().any() or code not in scores.columns or pd.isna(scores[code].get(days[i])):
            continue
        d0, base_px = days[i], float(s.iloc[i])
        win = slice(i - 119, i + 1)
        norm = lambda x: [round(float(v) / base_px * 100, 1) for v in x]
        b0 = float(bench.iloc[i])
        hist_r = s.iloc[i - 120:i + 1].pct_change().dropna()
        bench_r = bench.iloc[i - 120:i + 1].pct_change().dropna()
        beta = float(np.cov(hist_r, bench_r)[0, 1] / np.var(bench_r, ddof=1))
        ret = float(s.iloc[i + 20] / base_px - 1)
        bret = float(bench.iloc[i + 20] / b0 - 1)
        fut_r = s.iloc[i:i + 21].pct_change().dropna()
        fut_b = bench.iloc[i:i + 21].pct_change().dropna()
        big = fut_r.abs().sort_values(ascending=False).index[:3]
        today_scores = scores.loc[d0].dropna().sort_values(ascending=False)
        rank = int(list(today_scores.index).index(code)) + 1
        b = int(bucket[code].iloc[i])
        mask = (pb == b) & (pp + 20 < i)  # 只用「出題那天以前」已經知道答案的歷史
        qs.append({
            "code": code, "name": name_of(code), "date": d0.strftime("%Y-%m-%d"),
            "hist": norm(s.iloc[win]), "ma20": norm(ma20[code].iloc[win]), "ma60": norm(ma60[code].iloc[win]),
            "bench": [round(float(v) / b0 * 100, 1) for v in bench.iloc[win]],
            "fut": norm(s.iloc[i:i + 21]), "fut_bench": [round(float(v) / b0 * 100, 1) for v in bench.iloc[i:i + 21]],
            "clues": {"r20": round(float(r20[code].iloc[i]), 4), "r60": round(float(r60[code].iloc[i]), 4),
                      "above20": bool(s.iloc[i] > ma20[code].iloc[i]), "above60": bool(s.iloc[i] > ma60[code].iloc[i]),
                      "from_high": round(float(base_px / s.iloc[i - 119:i + 1].max() - 1), 4),
                      "vol": round(float(s.iloc[i - 19:i + 1].pct_change().std() * np.sqrt(252)), 4),
                      "mkt_r60": round(float(bench.iloc[i] / bench.iloc[i - 60] - 1), 4),
                      "mkt_above60": bool(bench.iloc[i] > bma60.iloc[i])},
            "base": {"bucket": b, "n": int(mask.sum()),
                     "p_up": round(float((pf[mask] > 0).mean()), 4) if mask.any() else None,
                     "mean": round(float(pf[mask].mean()), 4) if mask.any() else None},
            "ai": {"rank": rank, "n": len(today_scores), "buy": rank <= len(today_scores) / 2},
            "ret": round(ret, 4), "bench_ret": round(bret, 4), "beta": round(beta, 2),
            "market_part": round(beta * bret, 4), "own_part": round(ret - beta * bret, 4),
            "big_days": [{"date": d.strftime("%Y-%m-%d"), "r": round(float(fut_r[d]), 4),
                          "m": round(float(fut_b.get(d, 0)), 4)} for d in sorted(big)],
        })
    return {"generated": engine.now_str(), "questions": qs}


# ---------------------------------------------------------------- 主程式
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    mode = sys.argv[1] if len(sys.argv) > 1 else "market"
    engine.reset_busy()
    # 帳本相關的工作和產生網站分開跑：帳本先存檔（commit），網站失敗也不會弄丟下單
    if mode == "daily":
        engine.update()
    elif mode == "order":
        handle_order()
    elif mode == "lab":
        build_lab()
        build_dca()
    elif mode == "dca":
        build_dca()
    elif mode in ("site", "market"):
        build_site()
    else:
        sys.exit(f"不認得的模式：{mode}")
    if engine.get_state()["status"].get("error"):
        print("帳本更新錯誤：", engine.get_state()["status"]["error"])
