"""回測：如果過去幾年就用這個 AI 模型，100 萬會變多少？跟買 0050 放著比呢？

做法（walk-forward，一步一步往前走，不偷看未來）：
  1. 每 60 個交易日，只用「那天以前、答案已經揭曉」的資料重新訓練一次模型
  2. 每天收盤後用當時的模型幫每檔股票打分數
  3. 每 N 個交易日，選分數最高的幾檔，隔天開盤買進（等權重）
  4. 每次買賣都扣手續費和證交稅
用法：python backtest.py [開始年份，預設 2016]
"""
import sys

import numpy as np
import pandas as pd

import config as C
import data
import model

FEE = C.COMMISSION_RATE * C.COMMISSION_DISCOUNT
RETRAIN_EVERY = 60  # 每 60 個交易日重新訓練一次模型

# 後來才大漲、才被選進 0050 的股票。拿掉它們可以看出「用今天的名單回測」灌水多少。
LATER_WINNERS = ["3661", "3017", "6669", "2345", "3231", "2376", "2603", "2609", "2615",
                 "2360", "2059", "3711", "5880"]
_CACHE = {}


def load_prices():
    """還原權值價格，從 AI_TRAIN_START 開始（跟真實 AI 帳戶用同樣的訓練起點）。"""
    if "px" not in _CACHE:
        codes = list(C.UNIVERSE)
        print(f"下載 {len(codes)} 檔股票 + {C.BENCHMARK} 的歷史資料（還原權值）…", flush=True)
        px = data.adjusted_prices(codes + [C.BENCHMARK], start=C.AI_TRAIN_START)
        close, open_ = px["Close"].ffill(), px["Open"].copy()
        bench_c, bench_o = close.pop(C.BENCHMARK), open_.pop(C.BENCHMARK)
        worst = bench_c.pct_change().min()
        assert worst > -0.4, f"{C.BENCHMARK} 有異常單日跌幅 {worst:.0%}，可能分割沒還原"
        _CACHE["px"] = (close, open_, bench_c, bench_o)
    return _CACHE["px"]


def walk_forward_scores(close, market, start="2016-01-01"):
    """每個交易日、每檔股票的 AI 分數（都是用當時以前的資料訓練出來的，沒有偷看未來）。"""
    X, y = model.build_features(close, market), model.build_target(close)
    days = close.index[close.index >= start]
    parts = []
    for k in range(0, len(days), RETRAIN_EVERY):
        block = days[k:k + RETRAIN_EVERY]
        m = model.train(X, y, block[0])
        if m is None:
            continue
        xb = X.loc[X.index.get_level_values("date").isin(block)].dropna()
        parts.append(pd.Series(m.predict(xb.values), index=xb.index))
    return pd.concat(parts).unstack("code")


def simulate(close, open_, scores, start, top_n=None, rebalance=None, delay=1):
    """用事先算好的分數模擬 AI 帳戶。從 start 那天拿著 100 萬現金開始。"""
    top_n = top_n or C.AI_TOP_N
    rebalance = rebalance or C.AI_REBALANCE_DAYS
    days = scores.index[scores.index >= start]
    cl_all = close.loc[days]
    op_all = open_.loc[days].where(open_.loc[days] > 0, cl_all)
    cash, shares = float(C.START_CASH), {}
    last_reb, target, exec_at = -10**9, None, 0
    curve, trades_cost = [], 0.0
    for i, d in enumerate(days):
        if target is not None and i >= exec_at:  # 昨天收盤決定，今天開盤執行
            op = op_all.loc[d]
            val = cash + sum(s * op.get(c, np.nan) for c, s in shares.items())
            if not np.isnan(val):
                new = {c: val / len(target) / op[c] for c in target if op.get(c, 0) > 0}
                for c in set(shares) | set(new):
                    p = op.get(c)
                    if not p > 0:
                        new[c] = shares.get(c, 0)
                        continue
                    diff = (new.get(c, 0) - shares.get(c, 0)) * p
                    cost = abs(diff) * FEE + (-diff * C.TAX_STOCK if diff < 0 else 0)
                    cash -= diff + cost
                    trades_cost += cost
                shares = {c: s for c, s in new.items() if s > 0}
            target = None
        if i - last_reb >= rebalance:  # 收盤後：重新選股
            s = scores.loc[d].dropna().sort_values(ascending=False)
            if len(s):
                target, last_reb, exec_at = list(s.index[:top_n]), i, i + delay
        cl = cl_all.loc[d]
        curve.append(cash + sum(s * cl.get(c, 0) for c, s in shares.items()))
    return pd.Series(curve, index=days), trades_cost


def benchmarks(close, bench_c, bench_o, days):
    """對照組：第一天開盤全部買 0050 放著；以及股票池全部平均買（參考用）。"""
    b_shares = C.START_CASH / (bench_o.loc[days[0]] * (1 + FEE))
    bench = bench_c.loc[days] * b_shares
    ew_ret = close.pct_change(fill_method=None).loc[days].mean(axis=1).fillna(0)
    ew_ret.iloc[0] = 0
    return bench, C.START_CASH * (1 + ew_ret).cumprod()


def run(start_year=2016, top_n=None, rebalance=None, exclude=()):
    close, open_, bench_c, bench_o = load_prices()
    keep = [c for c in close.columns if c not in set(exclude)]
    close, open_ = close[keep], open_[keep]
    scores = walk_forward_scores(close, bench_c, f"{start_year}-01-01")
    ai, tc = simulate(close, open_, scores, f"{start_year}-01-01", top_n, rebalance)
    bench, ew = benchmarks(close, bench_c, bench_o, ai.index)
    return ai, bench, ew, tc


def stats(s: pd.Series):
    yrs = (s.index[-1] - s.index[0]).days / 365.25
    cagr = (s.iloc[-1] / C.START_CASH) ** (1 / yrs) - 1
    dd = (s / s.cummax() - 1).min()
    vol = s.pct_change().std() * np.sqrt(252)
    return {"最後金額": f"{s.iloc[-1]:,.0f}", "總報酬": f"{s.iloc[-1] / C.START_CASH - 1:+.1%}",
            "年化報酬": f"{cagr:+.1%}", "最大回檔": f"{dd:.1%}", "年化波動": f"{vol:.1%}"}


def yearly(df: pd.DataFrame):
    y = df.resample("YE").last()
    prev = y.shift(1)
    prev.iloc[0] = C.START_CASH
    return y / prev - 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 2016
    ai, bench, ew, tc = run(start)
    print(f"\n=== 回測 {ai.index[0].date()} ~ {ai.index[-1].date()}，起始 {C.START_CASH:,} 元 ===")
    print(pd.DataFrame({"AI 選股": stats(ai), f"買 {C.BENCHMARK} 放著": stats(bench),
                        "50 檔平均買*": stats(ew)}).to_string())
    print("* 50 檔平均買：用今天的股票名單、每天平均分配、沒扣成本，只用來看股票池本身多強")
    print(f"\nAI 帳戶這段期間總共付了 {tc:,.0f} 元的手續費＋稅")
    yr = yearly(pd.DataFrame({"AI": ai, C.BENCHMARK: bench}))
    yr.index = yr.index.year
    print("\n每年報酬：")
    print(yr.map(lambda v: f"{v:+.1%}").to_string())
