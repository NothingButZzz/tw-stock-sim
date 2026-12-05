"""網站伺服器。執行：python app.py，然後打開 http://localhost:8050"""
import math
import random
import sys
import threading
import time
import uuid

import pandas as pd
import yfinance as yf
from flask import Flask, jsonify, request, send_from_directory

import backtest
import config as C
import data
import engine
from ledger import name_of, load_quiz, save_quiz

sys.stdout.reconfigure(encoding="utf-8")
app = Flask(__name__, static_folder="web", static_url_path="")
app.json.sort_keys = False
PORT = 8050


# ---------------------------------------------------------------- 即時盤勢（Yahoo 約延遲 15~20 分鐘）
_quote_cache = {"t": 0, "data": None}


def market_snapshot():
    now = engine.dt.datetime.now(data.TPE)
    trading = now.weekday() < 5 and 9 <= now.hour < 14
    if time.time() - _quote_cache["t"] < (60 if trading else 1800) and _quote_cache["data"]:
        return _quote_cache["data"]
    st = engine.get_state()
    held = set().union(*[a["positions"] for a in st["accounts"].values()])
    codes = list(dict.fromkeys(list(C.UNIVERSE) + list(C.ETFS) + sorted(held)))
    syms = [data.yahoo_symbol(c) for c in codes]
    d = yf.download(syms + ["^TWII"], period="7d", interval="1d", auto_adjust=False,
                    progress=False, group_by="column", multi_level_index=True)["Close"]
    quotes = []
    for s in syms + ["^TWII"]:
        col = d[s].dropna()
        if len(col) < 2:
            continue
        code = s.split(".")[0] if s != "^TWII" else "TAIEX"
        last, prev = float(col.iloc[-1]), float(col.iloc[-2])
        quotes.append({"code": code, "name": "加權指數" if code == "TAIEX" else name_of(code),
                       "price": round(last, 2), "prev": round(prev, 2),
                       "chg": round(last - prev, 2), "pct": round(last / prev - 1, 4),
                       "date": col.index[-1].strftime("%Y-%m-%d"),
                       "kind": "index" if code == "TAIEX" else ("etf" if code in C.ETFS else "stock")})
    intraday = []
    try:
        h = yf.Ticker("^TWII").history(period="5d", interval="5m")
        if not h.empty:
            h.index = h.index.tz_convert("Asia/Taipei")
            last_day = h.index[-1].date()
            h = h[h.index.date == last_day]
            intraday = [{"t": i.strftime("%H:%M"), "v": round(float(v), 2)} for i, v in h["Close"].items()]
    except Exception:
        pass
    out = {"quotes": quotes, "intraday": intraday, "fetched": engine.now_str()}
    _quote_cache.update(t=time.time(), data=out)
    return out


def account_view(st, prices):
    """把帳本轉成網頁要顯示的樣子，用最新報價估算現在價值。"""
    out = {}
    for key, a in st["accounts"].items():
        pos = []
        for c, sh in a["positions"].items():
            px = prices.get(c) or 0
            cost = a["cost"][c]
            pos.append({"code": c, "name": name_of(c), "shares": sh, "price": px,
                        "cost": round(cost, 2), "value": round(sh * px),
                        "pnl": round(sh * (px - cost)), "pnl_pct": round(px / cost - 1, 4) if cost else 0})
        value = a["cash"] + sum(p["value"] for p in pos)
        out[key] = {"label": a["label"], "cash": round(a["cash"]), "value": round(value),
                    "pnl": round(value - C.START_CASH), "pnl_pct": round(value / C.START_CASH - 1, 4),
                    "positions": sorted(pos, key=lambda p: -p["value"]),
                    "pending": [{**o, "name": name_of(o["code"])} for o in a["pending"]], "trades": a["trades"][-60:][::-1],
                    "income": a["income"][::-1], "equity": a["equity"]}
    return out


# ---------------------------------------------------------------- API
@app.get("/")
def index():
    return send_from_directory("web", "index.html")


@app.get("/api/state")
def api_state():
    st = engine.get_state()
    try:
        mk = market_snapshot()
        prices = {q["code"]: q["price"] for q in mk["quotes"]}
    except Exception as e:
        mk, prices = {"quotes": [], "intraday": [], "error": str(e)}, {}
    return jsonify({"accounts": account_view(st, prices), "ai": st["ai"], "status": st["status"],
                    "start_date": st["start_date"], "last_processed": st["last_processed"],
                    "quiz": load_quiz(), "market": mk,
                    "config": {"start_cash": C.START_CASH, "top_n": C.AI_TOP_N,
                               "rebalance": C.AI_REBALANCE_DAYS, "benchmark": C.BENCHMARK,
                               "discount": C.COMMISSION_DISCOUNT,
                               "days_to_rebalance": None if st["ai"]["days_since_rebalance"] is None
                               else max(0, C.AI_REBALANCE_DAYS - st["ai"]["days_since_rebalance"])}})


@app.post("/api/update")
def api_update():
    force = bool((request.json or {}).get("force_ai"))
    threading.Thread(target=engine.update, kwargs={"force_ai": force}, daemon=True).start()
    return jsonify(ok=True)


@app.post("/api/order")
def api_order():
    j = request.json or {}
    try:
        if engine.get_state()["status"]["busy"]:
            raise ValueError("帳本正在更新，等幾秒再下單")
        engine.place_order(j.get("side"), j.get("code", ""), j.get("shares", 0), j.get("note", ""))
        return jsonify(ok=True)
    except Exception as e:
        return jsonify(ok=False, error=str(e)), 400


@app.post("/api/cancel")
def api_cancel():
    try:
        engine.cancel_order((request.json or {}).get("index", -1))
        return jsonify(ok=True)
    except Exception as e:
        return jsonify(ok=False, error=str(e)), 400


@app.get("/api/estimate")
def api_estimate():
    code = request.args.get("code", "").strip()
    try:
        sym = data.yahoo_symbol(code)
        px = float(yf.Ticker(sym).history(period="5d")["Close"].iloc[-1])
        est = engine.estimate_cost(request.args.get("side", "buy"), code,
                                   int(request.args.get("shares", 0) or 0), px)
        return jsonify(ok=True, name=name_of(code), price=round(px, 2), **est)
    except Exception as e:
        return jsonify(ok=False, error=f"查不到 {code}：{e}"), 400


# ---------------------------------------------------------------- 回測實驗室
_jobs = {}


@app.post("/api/backtest")
def api_backtest():
    j = request.json or {}
    jid = uuid.uuid4().hex[:8]
    _jobs[jid] = {"status": "running"}

    def work():
        try:
            ai, bench, ew, tc = backtest.run(int(j.get("start_year", 2016)), top_n=int(j.get("top_n", 5)),
                                             rebalance=int(j.get("rebalance", 20)),
                                             exclude=backtest.LATER_WINNERS if j.get("exclude") else ())
            weekly = pd.DataFrame({"ai": ai, "bench": bench, "ew": ew}).resample("W").last().dropna()
            yearly = pd.DataFrame({"ai": ai, "bench": bench}).resample("YE").last()
            prev = yearly.shift(1); prev.iloc[0] = C.START_CASH
            yearly = (yearly / prev - 1).round(4)
            _jobs[jid] = {"status": "done", "fees": round(tc),
                          "stats": {"ai": backtest.stats(ai), "bench": backtest.stats(bench),
                                    "ew": backtest.stats(ew)},
                          "curve": [{"d": d.strftime("%Y-%m-%d"), "ai": round(r.ai), "bench": round(r.bench),
                                     "ew": round(r.ew)} for d, r in weekly.iterrows()],
                          "yearly": [{"y": d.year, "ai": r.ai, "bench": r.bench} for d, r in yearly.iterrows()]}
        except Exception as e:
            _jobs[jid] = {"status": "error", "error": str(e)}

    threading.Thread(target=work, daemon=True).start()
    return jsonify(id=jid)


@app.get("/api/backtest/<jid>")
def api_backtest_result(jid):
    return jsonify(_jobs.get(jid, {"status": "missing"}))


# ---------------------------------------------------------------- 猜漲跌練習
_quiz = {}
QUIZ_LOOKBACK, QUIZ_AHEAD = 120, 20


@app.get("/api/quiz")
def api_quiz():
    px = backtest._prices(2016)
    close = px["Close"].ffill()
    bench = close[C.BENCHMARK]
    stocks = [c for c in close.columns if c != C.BENCHMARK]
    while True:
        code = random.choice(stocks)
        s = close[code].dropna()
        if len(s) < QUIZ_LOOKBACK + QUIZ_AHEAD + 300:
            continue
        i = random.randint(QUIZ_LOOKBACK + 250, len(s) - QUIZ_AHEAD - 1)
        break
    hist, fut = s.iloc[i - QUIZ_LOOKBACK + 1:i + 1], s.iloc[i:i + QUIZ_AHEAD + 1]
    base = float(hist.iloc[-1])
    qid = uuid.uuid4().hex[:8]
    b0, b1 = float(bench.loc[fut.index[0]]), float(bench.loc[fut.index[-1]])
    _quiz[qid] = {"code": code, "name": name_of(code), "date": hist.index[-1].strftime("%Y-%m-%d"),
                  "future": [round(float(v) / base * 100, 2) for v in fut.values],
                  "ret": round(float(fut.iloc[-1]) / base - 1, 4), "bench_ret": round(b1 / b0 - 1, 4)}
    return jsonify(id=qid, series=[round(float(v) / base * 100, 2) for v in hist.values])


@app.post("/api/quiz/<qid>")
def api_quiz_answer(qid):
    q = _quiz.pop(qid, None)
    if not q:
        return jsonify(ok=False, error="題目過期了，換一題"), 400
    buy = (request.json or {}).get("choice") == "buy"
    correct = (q["ret"] > 0) == buy
    with engine.LOCK:
        z = load_quiz()
        z["played"] += 1
        z["correct"] += int(correct)
        z["my_return"] = round(z["my_return"] + (q["ret"] if buy else 0), 4)
        z["always_buy_return"] = round(z["always_buy_return"] + q["ret"], 4)
        save_quiz(z)
    return jsonify(ok=True, correct=correct, buy=buy, quiz=z, **q)


# ---------------------------------------------------------------- 背景自動更新
def auto_update():
    while True:
        try:
            engine.update()
        except Exception as e:
            print("自動更新失敗：", e)
        time.sleep(30 * 60)


if __name__ == "__main__":
    engine.reset_busy()
    threading.Thread(target=auto_update, daemon=True).start()
    print(f"\n  模擬交易網站已啟動： http://localhost:{PORT}\n  （關掉這個視窗網站就會停止）\n")
    app.run(host="127.0.0.1", port=PORT, debug=False, threaded=True)
