"""從 Yahoo Finance 抓台股資料（免費、不用帳號）。"""
import datetime as dt
import functools
import warnings

import pandas as pd
import yfinance as yf

from config import DATA_READY_HOUR

warnings.filterwarnings("ignore", category=FutureWarning)
TPE = dt.timezone(dt.timedelta(hours=8))


@functools.lru_cache(maxsize=None)
def yahoo_symbol(code: str) -> str:
    """台股代號 -> Yahoo 代號。上市是 .TW，上櫃是 .TWO。"""
    from config import UNIVERSE, ETFS
    if code in UNIVERSE or code in ETFS:  # 常用清單都是上市，不用查
        return code + ".TW"
    for suffix in (".TW", ".TWO"):
        h = yf.Ticker(code + suffix).history(period="5d", auto_adjust=False)
        if not h.empty:
            return code + suffix
    raise ValueError(f"找不到股票代號 {code}（上市、上櫃都查不到）")


def _strip_tz(idx):
    idx = pd.to_datetime(idx)
    return idx.tz_localize(None) if idx.tz is not None else idx


def drop_unfinished_today(df: pd.DataFrame) -> pd.DataFrame:
    """盤中或剛收盤時，今天的資料還不完整，先不要用。"""
    now = dt.datetime.now(TPE)
    today = pd.Timestamp(now.date())
    if now.hour < DATA_READY_HOUR and len(df) and df.index[-1] >= today:
        df = df[df.index < today]
    return df


def raw_prices(codes, start) -> dict:
    """未還原的真實成交價（模擬帳本用這個）。回傳 {'Open': df, 'Close': df}，欄位是股票代號。"""
    return _download(codes, start, adjust=False)


def adjusted_prices(codes, start) -> dict:
    """還原權值價格（含配息、分割調整）。回測、AI 模型訓練用這個。"""
    return _download(codes, start, adjust=True)


def _download(codes, start, adjust):
    codes = list(dict.fromkeys(codes))
    syms = [yahoo_symbol(c) for c in codes]
    d = yf.download(syms, start=start, auto_adjust=adjust, progress=False,
                    group_by="column", multi_level_index=True)
    out = {}
    for f in ("Open", "Close"):
        x = d[f].copy()
        x.columns = [str(s).split(".")[0] for s in x.columns]
        x.index = _strip_tz(x.index)
        out[f] = drop_unfinished_today(x.dropna(how="all"))
    if adjust:
        _fix_unadjusted_splits(out)
    return out


def _fix_unadjusted_splits(px: dict):
    """Yahoo 的台股資料有時沒有把「股票分割」完整還原（例如 0050 在 2025-06 一拆四，
    Yahoo 2014 年以前的價格沒調整），會出現假的單日 -75%。
    台股單日漲跌幅上限是 10%，所以單日變動超過 ±35% 一定是資料問題：
    把那天之前的價格乘上分割比例（取整數倍），讓價格接起來。"""
    close = px["Close"]
    for code in close.columns:
        s = close[code].dropna()
        r = s / s.shift(1)
        for i in range(5, len(s)):  # 跳過剛上市前幾天（沒有漲跌幅限制）
            jump = r.iloc[i]
            if 0.65 < jump < 1.35:
                continue
            k = round(1 / jump) if jump < 1 else 1 / round(jump)
            day = s.index[i]
            for f in px:
                px[f].loc[px[f].index < day, code] /= k


def corporate_actions(code: str, after: pd.Timestamp):
    """回傳某檔股票在 after 之後的 (除息日, 每股現金股利) 和 (分割日, 比例)。"""
    t = yf.Ticker(yahoo_symbol(code))
    div = t.dividends
    spl = t.splits
    div.index, spl.index = _strip_tz(div.index).normalize(), _strip_tz(spl.index).normalize()
    div = div[div.index > after].round(4)
    spl = spl[spl.index > after]
    return list(div.items()), list(spl.items())
