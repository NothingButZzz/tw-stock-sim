"""回測：如果過去幾年就用這個 AI 模型，100 萬會變多少？跟買 0050 放著比呢？

做法（walk-forward，一步一步往前走，不偷看未來）：
  1. 在某一天收盤後，只用「那天以前」的資料訓練模型
  2. 選出分數最高的 5 檔，隔天開盤買進（等權重）
  3. 每 20 個交易日重複一次
  4. 每次買賣都扣手續費和證交稅
用法：python backtest.py [開始年份，預設 2016]
"""
import sys

import numpy as np
import pandas as pd

import config as C
import data
import model

sys.stdout.reconfigure(encoding="utf-8")
FEE = C.COMMISSION_RATE * C.COMMISSION_DISCOUNT
RETRAIN_EVERY = 60  # 每 60 個交易日重新訓練一次模型（加快速度）


# 後來才大漲、才被選進 0050 的股票。拿掉它們可以看出「用今天的名單回測」灌水多少。
LATER_WINNERS = ["3661", "3017", "6669", "2345", "3231", "2376", "2603", "2609", "2615",
                 "2360", "2059", "3711", "5880"]
_CACHE = {}


def _prices(start_year):
    key = start_year
    if key not in _CACHE:
        codes = list(C.UNIVERSE)
        print(f"下載 {len(codes)} 檔股票 + {C.BENCHMARK} 的歷史資料（還原權值）…")
        _CACHE[key] = data.adjusted_prices(codes + [C.BENCHMARK], start=f"{start_year - 3}-01-01")
    return _CACHE[key]


def run(start_year=2016, delay=1, top_n=None, rebalance=None, exclude=()):
    """delay = 決定之後隔幾個交易日開盤才下單（1 = 隔天開盤）。
    top_n / rebalance = 持有幾檔、幾天調整一次；exclude = 不要放進股票池的代號。"""
    top_n = top_n or C.AI_TOP_N
    rebalance = rebalance or C.AI_REBALANCE_DAYS
    px = _prices(start_year)
    close, open_ = px["Close"].ffill(), px["Open"].copy()
    bench_c, bench_o = close.pop(C.BENCHMARK), open_.pop(C.BENCHMARK)
    keep = [c for c in close.columns if c not in set(exclude)]
    close, open_ = close[keep], open_[keep]

    # 檢查：分割有沒有被正確還原（不該出現單日 -40% 以上）
    worst = bench_c.pct_change().min()
    assert worst > -0.4, f"{C.BENCHMARK} 有異常單日跌幅 {worst:.0%}，可能分割沒還原"

    X, y = model.build_features(close, bench_c), model.build_target(close)
    days = close.index[close.index >= f"{start_year}-01-01"]

    cash, shares = float(C.START_CASH), {}
    m, last_train, last_reb, target, exec_at = None, -10**9, -10**9, None, 0
    curve, trades_cost = [], 0.0
    for i, d in enumerate(days):
        # (A) 昨天收盤決定的調整，今天開盤執行
        if target is not None and i >= exec_at:
            op = open_.loc[d].where(open_.loc[d] > 0, close.loc[d])
            val = cash + sum(s * op.get(c, np.nan) for c, s in shares.items())
            if not np.isnan(val):
                new = {}
                for c in target:
                    if op.get(c, 0) > 0:
                        new[c] = val / len(target) / op[c]
                for c in set(shares) | set(new):
                    p = op.get(c)
                    if not p > 0:
                        new[c] = shares.get(c, 0)  # 停牌：維持原樣
                        continue
                    diff = (new.get(c, 0) - shares.get(c, 0)) * p
                    cost = abs(diff) * FEE + (-diff * (C.TAX_STOCK) if diff < 0 else 0)
                    cash -= diff + cost
                    trades_cost += cost
                shares = {c: s for c, s in new.items() if s > 0}
            target = None
        # (B) 收盤後：要不要重新選股？
        if i - last_reb >= rebalance:
            if i - last_train >= RETRAIN_EVERY or m is None:
                m, last_train = model.train(X, y, d), i
            if m is not None:
                s = model.score(m, X, d)
                target, last_reb, exec_at = list(s.index[:top_n]), i, i + delay
        cl = close.loc[d]
        curve.append(cash + sum(s * cl.get(c, 0) for c, s in shares.items()))

    ai = pd.Series(curve, index=days)
    # 對照組：第一天開盤全部買 0050，之後什麼都不做
    b_open = bench_o.loc[days[0]]
    b_shares = C.START_CASH / (b_open * (1 + FEE))
    bench = bench_c.loc[days] * b_shares
    # 第二個對照組：50 檔全部平均買（看「股票池本身」有多強，用來檢驗 AI 有沒有真的加分）
    ew_ret = close.pct_change(fill_method=None).loc[days].mean(axis=1).fillna(0)
    ew_ret.iloc[0] = 0
    ew = C.START_CASH * (1 + ew_ret).cumprod()
    return ai, bench, ew, trades_cost


def stats(s: pd.Series):
    yrs = (s.index[-1] - s.index[0]).days / 365.25
    cagr = (s.iloc[-1] / C.START_CASH) ** (1 / yrs) - 1
    dd = (s / s.cummax() - 1).min()
    vol = s.pct_change().std() * np.sqrt(252)
    return {"最後金額": f"{s.iloc[-1]:,.0f}", "總報酬": f"{s.iloc[-1] / C.START_CASH - 1:+.1%}",
            "年化報酬": f"{cagr:+.1%}", "最大回檔": f"{dd:.1%}", "年化波動": f"{vol:.1%}"}


if __name__ == "__main__":
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 2016
    ai, bench, ew, tc = run(start)
    print(f"\n=== 回測 {ai.index[0].date()} ~ {ai.index[-1].date()}，起始 {C.START_CASH:,} 元 ===")
    print(pd.DataFrame({"AI 選股": stats(ai), f"買 {C.BENCHMARK} 放著": stats(bench),
                        "50 檔平均買*": stats(ew)}).to_string())
    print("* 50 檔平均買：用今天的股票名單、每天平均分配、沒扣成本，只用來看股票池本身多強")
    print(f"\nAI 帳戶這段期間總共付了 {tc:,.0f} 元的手續費＋稅")
    df = pd.DataFrame({"AI": ai, C.BENCHMARK: bench, "50檔平均": ew})
    yearly = df.resample("YE").last()
    prev = yearly.shift(1)
    prev.iloc[0] = C.START_CASH
    yearly = yearly / prev - 1
    yearly.index = yearly.index.year
    print("\n每年報酬：")
    print(yearly.map(lambda v: f"{v:+.1%}").to_string())
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        plt.rcParams["font.family"] = ["Microsoft JhengHei", "sans-serif"]
        fig, ax = plt.subplots(figsize=(10, 5))
        (ai / 1e4).plot(ax=ax, label="AI 選股（前 5 名，每月調整）", lw=1.6)
        (bench / 1e4).plot(ax=ax, label=f"買 {C.BENCHMARK} 放著", lw=1.6, color="gray")
        (ew / 1e4).plot(ax=ax, label="50 檔平均買（參考）", lw=1, color="gray", ls="--")
        ax.set_yscale("log")
        ax.set_ylabel("萬元（對數刻度）"); ax.set_title("回測：虛擬 100 萬的變化（已扣手續費與稅）")
        ax.legend(); ax.grid(alpha=.3)
        fig.tight_layout(); fig.savefig("backtest.png", dpi=120)
        print("\n圖表已存成 backtest.png")
    except ImportError:
        pass
