"""AI 選股模型。

想法很單純：只看「過去的股價走勢」（動能、波動、離均線多遠…），
讓機器學習模型去猜「未來 20 個交易日，哪幾檔會比其他股票漲得多」，
然後買分數最高的幾檔。

這是很常見的入門量化策略，但要有心理準備：
只用股價的模型，在回測裡看起來不錯、真正上線後失靈，是非常常見的事。
"""
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

HORIZON = 20  # 預測未來 20 個交易日

FEATURES = ["r5", "r20", "r60", "r120", "vol20", "gap20", "gap60", "from_high120",
            "mkt_r20", "mkt_r60", "mkt_vol20"]


def build_features(close: pd.DataFrame, market: pd.Series) -> pd.DataFrame:
    """close: 日期 × 股票 的還原收盤價。回傳 (日期, 股票) 為索引的特徵表。"""
    ret = close.pct_change(fill_method=None)
    f = {
        "r5": close.pct_change(5, fill_method=None),
        "r20": close.pct_change(20, fill_method=None),
        "r60": close.pct_change(60, fill_method=None),
        "r120": close.pct_change(120, fill_method=None),
        "vol20": ret.rolling(20).std(),
        "gap20": close / close.rolling(20).mean() - 1,
        "gap60": close / close.rolling(60).mean() - 1,
        "from_high120": close / close.rolling(120).max() - 1,
    }
    # 個股特徵在每一天做「排名百分比」，讓不同年份、不同股票可以比較
    f = {k: v.rank(axis=1, pct=True) for k, v in f.items()}
    mret = market.pct_change(fill_method=None)
    mkt = {"mkt_r20": market.pct_change(20, fill_method=None),
           "mkt_r60": market.pct_change(60, fill_method=None),
           "mkt_vol20": mret.rolling(20).std()}
    for k, s in mkt.items():
        f[k] = pd.DataFrame({c: s for c in close.columns})
    X = pd.concat({k: v.stack(future_stack=True) for k, v in f.items()}, axis=1)
    X.index.names = ["date", "code"]
    return X[FEATURES]


def build_target(close: pd.DataFrame) -> pd.Series:
    """目標：未來 20 天報酬 減掉 當天所有股票的平均（也就是「贏過大家多少」）。"""
    fwd = close.shift(-HORIZON) / close - 1
    excess = fwd.sub(fwd.mean(axis=1), axis=0)
    y = excess.stack(future_stack=True)
    y.index.names = ["date", "code"]
    return y


def train(X: pd.DataFrame, y: pd.Series, until: pd.Timestamp):
    """只用 until 之前「答案已經揭曉」的資料訓練（避免偷看未來）。"""
    dates = X.index.get_level_values("date").unique().sort_values()
    pos = dates.searchsorted(until, side="right") - 1 - HORIZON
    if pos < 250:
        return None
    cutoff = dates[pos]
    data = pd.concat([X, y.rename("y")], axis=1)
    data = data[data.index.get_level_values("date") <= cutoff].dropna()
    m = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=15,
                                      min_samples_leaf=300, l2_regularization=1.0, random_state=0)
    m.fit(data[FEATURES].values, data["y"].values)
    return m


def score(model, X: pd.DataFrame, date: pd.Timestamp) -> pd.Series:
    """某一天每檔股票的分數，越高代表模型越看好。"""
    today = X.xs(date, level="date").dropna()
    if today.empty:
        return pd.Series(dtype=float)
    return pd.Series(model.predict(today.values), index=today.index).sort_values(ascending=False)


def pick(close: pd.DataFrame, market: pd.Series, top_n: int):
    """給模擬帳戶用：用到最新一天為止的資料訓練，回傳 (前 N 名, 全部分數)。"""
    X, y = build_features(close, market), build_target(close)
    last = close.index[-1]
    m = train(X, y, last)
    s = score(m, X, last)
    return list(s.index[:top_n]), s
