"""模擬交易引擎：網站跟命令列共用這一份邏輯。

規則（跟真實世界一樣，不能偷看未來）：
  - 所有下單都是「預約單」，選開盤（9:00）或收盤（13:30）成交：在那個時間之前下的單用當天的價格，之後下的等下一個交易日
  - 每次成交照台股規則扣手續費、證交稅
  - 除息日自動把股利匯進現金（股利 >= 2 萬元扣 2.11% 二代健保）
  - 帳戶：AI（模型自己操作）、每位玩家各一本（config.PLAYERS，自己下單）、0050（第一天全部買 0050 放著）
"""
import datetime as dt
import re
import threading
import traceback

import pandas as pd

import config as C
import data
import model
from ledger import Account, load_state, save_state, name_of, commission, sell_tax, CUTOFF, AT_LABEL

LOCK = threading.RLock()
assert not {"ai", "bench"} & set(C.PLAYERS), "玩家的 key 不能叫 ai 或 bench"
ACCOUNTS = {"ai": "AI 帳戶", **{k: p["label"] for k, p in C.PLAYERS.items()}, "bench": f"買 {C.BENCHMARK} 放著"}

PIPELINE = [
    ("fetch", "下載最新股價", f"從 Yahoo 抓 50 檔大型股從 {C.AI_TRAIN_START[:4]} 年到今天的還原股價"),
    ("features", "計算特徵", "每檔股票算 11 個數字：近 5/20/60/120 天漲幅、波動、離均線多遠、大盤狀況…"),
    ("train", "訓練模型", "用『答案已經揭曉』的歷史資料，教模型認出未來 20 天會跑贏大家的股票長什麼樣子"),
    ("score", "幫每檔股票打分數", "模型對今天的 50 檔股票各給一個分數，越高代表越看好"),
    ("pick", f"選出前 {C.AI_TOP_N} 名", f"分數最高的 {C.AI_TOP_N} 檔，每檔分配差不多的金額"),
    ("orders", "排預約單", "比對現在的持股，算出要賣什麼、買什麼"),
    ("fill", "下一個交易日開盤成交", "等到下一個交易日開盤價出來，預約單才會成交"),
]


def now_str():
    return dt.datetime.now(data.TPE).strftime("%Y-%m-%d %H:%M")


# ---------------------------------------------------------------- 狀態
def get_state():
    with LOCK:
        st = load_state()
        if st is None:
            st = _init_state()
            save_state(st)
        _ensure_accounts(st)
        return st


def _ensure_accounts(st):
    """config 新增玩家時，幫舊帳本補一本新的 100 萬存摺，從目前結算到的那天開始算。
    這裡不存檔：下一次結算或下單時會跟著存進 state.json。"""
    accts = st["accounts"]
    for k, label in ACCOUNTS.items():
        if k not in accts:
            accts[k] = {**Account.new(label), "joined": st["last_processed"]}
    st["accounts"] = {**{k: accts[k] for k in ACCOUNTS}, **{k: v for k, v in accts.items() if k not in ACCOUNTS}}


def _init_state():
    raw = data.raw_prices([C.BENCHMARK], start=(pd.Timestamp.today() - pd.Timedelta(days=20)).date())
    last = raw["Close"].index[-1].strftime("%Y-%m-%d")
    st = {"created": now_str(), "start_date": last, "last_processed": last,
          "accounts": {k: Account.new(v) for k, v in ACCOUNTS.items()},
          "ai": {"days_since_rebalance": None, "pipeline": _blank_pipeline(), "picks": [],
                 "history": []},
          "status": {"busy": False, "message": "", "error": ""}}
    Account(st["accounts"]["bench"]).queue("buy", C.BENCHMARK, value="all", note="對照組：全部買進放著")
    return st


def reset_busy():
    """程式啟動時呼叫：上次如果在更新途中被關掉，busy 會卡在 True，這裡解除。"""
    with LOCK:
        st = get_state()
        if st["status"].get("busy"):
            st["status"].update(busy=False, message="上次更新被中斷，已重設")
            for p in st["ai"]["pipeline"]:
                if p["status"] == "running" and p["key"] != "fill":
                    p["status"] = "waiting"
            save_state(st)


def _blank_pipeline():
    return [{"key": k, "title": t, "desc": d, "status": "waiting", "time": "", "detail": ""}
            for k, t, d in PIPELINE]


def _step(st, key, status, detail=""):
    for p in st["ai"]["pipeline"]:
        if p["key"] == key:
            p.update(status=status, time=now_str(), detail=detail)
    st["status"]["message"] = next(p["title"] for p in st["ai"]["pipeline"] if p["key"] == key)
    save_state(st)


# ---------------------------------------------------------------- 每日更新
def update(force_ai=False):
    """把帳本推進到最新的交易日；如果 AI 該調整了，就跑一次 AI 流程。"""
    with LOCK:
        st = get_state()
        if st["status"]["busy"]:
            return
        st["status"].update(busy=True, error="", message="更新帳本")
        save_state(st)
    try:
        _advance(st)
        due = st["ai"]["days_since_rebalance"]
        if force_ai or due is None or due >= C.AI_REBALANCE_DAYS:
            _ai_decide(st)
        st["status"]["message"] = f"已更新到 {st['last_processed']}"
        st["status"]["updated_at"] = now_str()
    except Exception as e:  # 網路斷線等等，把錯誤顯示在網頁上
        st["status"]["error"] = f"{type(e).__name__}: {e}"
        traceback.print_exc()
    finally:
        st["status"]["busy"] = False
        with LOCK:
            save_state(st)


def _advance(st):
    accts = {k: Account(v) for k, v in st["accounts"].items()}
    codes = {C.BENCHMARK}
    for a in accts.values():
        codes |= set(a.d["positions"]) | {o["code"] for o in a.d["pending"]}
    last = pd.Timestamp(st["last_processed"])
    raw = data.raw_prices(sorted(codes), start=(last - pd.Timedelta(days=15)).date())
    opens, closes_raw = raw["Open"], raw["Close"]
    closes = closes_raw.ffill()  # 算市值用：停牌的股票沿用前一天收盤價
    new_days = [d for d in closes.index if d > last]
    if not new_days:
        return
    actions = {}
    held = set().union(*[a.d["positions"] for a in accts.values()]) | codes
    for c in held:
        try:
            actions[c] = data.corporate_actions(c, last)
        except Exception:
            actions[c] = ([], [])
    for d in new_days:
        ds = d.strftime("%Y-%m-%d")
        for a in accts.values():
            for c, (divs, splits) in actions.items():
                for day, ratio in splits:
                    if day == d:
                        a.split(ds, c, ratio)
                for day, dps in divs:
                    if day == d:
                        a.dividend(ds, c, float(dps))
            op = {c: float(v) for c, v in opens.loc[d].dropna().items() if v > 0}
            a.fill_pending(ds, op, "open")
            # 收盤單用當天真的收盤價；停牌（沒有收盤價）的單留到下一天
            cl = {c: float(v) for c, v in closes_raw.loc[d].dropna().items() if v > 0}
            a.fill_pending(ds, cl, "close")
            a.mark(ds, {c: float(v) for c, v in closes.loc[d].dropna().items()})
        if st["ai"]["days_since_rebalance"] is not None:
            st["ai"]["days_since_rebalance"] += 1
    st["last_processed"] = new_days[-1].strftime("%Y-%m-%d")
    for p in st["ai"]["pipeline"]:
        if p["key"] == "fill" and p["status"] == "running":
            p.update(status="done", time=now_str(), detail=f"已在 {st['last_processed']} 前成交")


def _ai_decide(st):
    st["ai"]["pipeline"] = _blank_pipeline()
    _step(st, "fetch", "running")
    codes = list(C.UNIVERSE)
    start = C.AI_TRAIN_START  # 跟回測實驗室預設（2016 起）用同樣的訓練資料起點
    adj = data.adjusted_prices(codes + [C.BENCHMARK], start=start)
    close = adj["Close"].ffill()
    market = close.pop(C.BENCHMARK)
    close = close[close.index <= pd.Timestamp(st["last_processed"])]
    market = market.loc[close.index]
    _step(st, "fetch", "done", f"{close.shape[1]} 檔股票，{len(close)} 個交易日，最新到 {close.index[-1].date()}")

    _step(st, "features", "running")
    X, y = model.build_features(close, market), model.build_target(close)
    _step(st, "features", "done", f"共 {len(X.dropna()):,} 筆（日期 × 股票）資料")

    _step(st, "train", "running")
    m = model.train(X, y, close.index[-1])
    _step(st, "train", "done", f"用 {C.AI_TRAIN_START[:4]} 年到 {close.index[-21].date()} 的資料訓練完成（最後 20 天的答案還沒揭曉，不能用）")

    _step(st, "score", "running")
    scores = model.score(m, X, close.index[-1])
    _step(st, "score", "done", f"最看好 {name_of(scores.index[0])}，最不看好 {name_of(scores.index[-1])}")

    _step(st, "pick", "running")
    top = list(scores.index[:C.AI_TOP_N])
    r20, r60 = close.pct_change(20).iloc[-1], close.pct_change(60).iloc[-1]
    vol = close.pct_change().rolling(20).std().iloc[-1] * (252 ** .5)
    st["ai"]["picks"] = [{"code": c, "name": name_of(c), "score": round(float(scores[c]) * 100, 2),
                          "rank": i + 1, "r20": round(float(r20[c]), 4), "r60": round(float(r60[c]), 4),
                          "vol": round(float(vol[c]), 4), "chosen": c in top}
                         for i, c in enumerate(scores.index)]
    _step(st, "pick", "done", "、".join(name_of(c) for c in top))

    _step(st, "orders", "running")
    a = Account(st["accounts"]["ai"])
    a.d["pending"] = []
    last_px = {c: float(v) for c, v in data.raw_prices(codes, start=(pd.Timestamp(st["last_processed"]) - pd.Timedelta(days=10)).date())["Close"].ffill().iloc[-1].items()}
    total = a.value(last_px) * (1 - C.AI_CASH_BUFFER)
    target = total / len(top)
    n_orders = 0
    for c, sh in list(a.d["positions"].items()):
        if c not in top:
            a.queue("sell", c, shares=sh, note="跌出前 5 名，全部賣出"); n_orders += 1
    for c in top:
        cur = a.d["positions"].get(c, 0) * last_px.get(c, 0)
        diff = target - cur
        if abs(diff) < target * 0.05:
            continue
        if diff > 0:
            a.queue("buy", c, value=round(diff), note=f"進入前 5 名，目標約 {target:,.0f} 元"); n_orders += 1
        else:
            a.queue("sell", c, shares=int(-diff // last_px[c]), note="比重太高，賣掉一部分"); n_orders += 1
    st["ai"]["days_since_rebalance"] = 0
    st["ai"]["history"].append({"date": st["last_processed"], "picks": top})
    _step(st, "orders", "done", f"排了 {n_orders} 張預約單" if n_orders else "持股已經是前 5 名，不用動")
    _step(st, "fill", "running" if n_orders else "done", "等下一個交易日開盤" if n_orders else "")


# ---------------------------------------------------------------- 手動下單
def place_order(side, code, shares, note="", account="me", at="open", when=None):
    """排一張預約單，回傳一句「大概什麼時候成交」。when：下單時間（有時區的 datetime，預設現在）。"""
    if account not in C.PLAYERS:
        raise ValueError(f"沒有這本存摺：{account}")
    if at not in CUTOFF:
        raise ValueError("成交時間只能選開盤（open）或收盤（close）")
    code = str(code).strip().upper().replace(".TWO", "").replace(".TW", "")
    if not re.fullmatch(r"\d{4,6}[A-Z]?", code):
        raise ValueError(f"股票代號格式不對：{code}")
    shares = int(shares)
    if side not in ("buy", "sell") or not 0 < shares <= 10_000_000:
        raise ValueError("買賣方向或股數不正確")
    note = str(note or "")[:300]
    data.yahoo_symbol(code)  # 確認代號存在
    with LOCK:
        st = get_state()
        a = Account(st["accounts"][account])
        if side == "sell" and a.d["positions"].get(code, 0) < shares:
            raise ValueError(f"{C.PLAYERS[account]['label']}只有 {a.d['positions'].get(code, 0)} 股 {name_of(code)}")
        a.queue(side, code, shares=shares, note=note, at=at, when=when)
        save_state(st)
        return fill_hint(a.d["pending"][-1], st["last_processed"])


def fill_hint(o, last_processed):
    """跟下單的人說這張單大概什麼時候成交（不知道國定假日，遇到休市會順延）。"""
    at, day, t = o.get("at", "open"), o["placed"], o.get("placed_time")
    if dt.date.fromisoformat(day).weekday() < 5 and t and t < CUTOFF[at] and last_processed < day:
        return f"今天（{int(day[5:7])}/{int(day[8:])}）的{AT_LABEL[at]}成交（今天休市就順延）"
    return f"下一個交易日的{AT_LABEL[at]}成交"


def cancel_order(order_id, accounts=("me",)):
    """只在 accounts 這幾本存摺裡找這張預約單（玩家只能取消自己的單）。回傳是哪一本。"""
    with LOCK:
        st = get_state()
        for k in accounts:
            pend = st["accounts"][k]["pending"]
            keep = [o for o in pend if o.get("id") != order_id]
            if len(keep) < len(pend):
                st["accounts"][k]["pending"] = keep
                save_state(st)
                return k
        raise ValueError(f"找不到編號 {order_id} 的預約單（可能已經成交或取消了）")


def estimate_cost(side, code, shares, price):
    amt = shares * price
    fee = commission(amt)
    tax = sell_tax(code, amt) if side == "sell" else 0
    return {"amount": round(amt), "fee": fee, "tax": tax,
            "total": round(amt + fee) if side == "buy" else round(amt - fee - tax)}
