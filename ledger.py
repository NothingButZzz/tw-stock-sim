"""帳本：記錄現金、持股、每一筆交易，並照台股規則算手續費和稅。"""
import json
import math
import uuid
import datetime as dt
from pathlib import Path

import config as C

STATE_FILE = Path(__file__).with_name("state.json")
TPE = dt.timezone(dt.timedelta(hours=8))

# 成交時間：在這個時間（台北，不含）之前下的單，可以用「當天」的開盤／收盤價成交；
# 之後才下的單，等下一個交易日。這樣永遠不會用到下單當下已經知道的價格。
CUTOFF = {"open": "09:00", "close": "13:30"}
AT_LABEL = {"open": "開盤價（9:00）", "close": "收盤價（13:30）"}


def ready(o: dict, date: str, at: str) -> bool:
    """這張預約單能不能用 date 這天的 at 價格成交。"""
    placed = o.get("placed")
    if not placed or date > placed:
        return True
    t = o.get("placed_time")  # 舊的單沒有時間：照舊規則，下單隔天才成交
    return date == placed and t is not None and t < CUTOFF[at]


def is_etf(code: str) -> bool:
    return code.startswith("00")


def commission(amount: float) -> int:
    """手續費 = 成交金額 × 0.1425% × 折扣，無條件捨去，且有最低收費。"""
    return max(C.COMMISSION_MIN, math.floor(amount * C.COMMISSION_RATE * C.COMMISSION_DISCOUNT))


def sell_tax(code: str, amount: float) -> int:
    """證交稅只在賣出時收：股票 0.3%、ETF 0.1%。"""
    return math.floor(amount * (C.TAX_ETF if is_etf(code) else C.TAX_STOCK))


def name_of(code: str) -> str:
    return C.UNIVERSE.get(code) or C.ETFS.get(code) or code


class Account:
    def __init__(self, d: dict):
        self.d = d  # 直接存在 state.json 裡的 dict

    @staticmethod
    def new(label: str) -> dict:
        return {"label": label, "cash": C.START_CASH, "positions": {}, "cost": {},
                "pending": [], "trades": [], "income": [], "equity": []}

    # ---------- 下單（排隊，等開盤或收盤成交） ----------
    def queue(self, side, code, shares=None, value=None, note="", at="open", when=None):
        """at：open = 開盤價（9:00）成交，close = 收盤價（13:30）成交。
        when：下單時間（台北時間，預設現在）。在 CUTOFF 之前下的單可以用當天的價格成交。"""
        if at not in CUTOFF:
            raise ValueError(f"成交時間只能是 open 或 close：{at}")
        when = (when or dt.datetime.now(TPE)).astimezone(TPE)
        self.d["pending"].append({"id": uuid.uuid4().hex[:8], "side": side, "code": code,
                                  "shares": shares, "value": value, "note": note, "at": at,
                                  "placed": when.strftime("%Y-%m-%d"), "placed_time": when.strftime("%H:%M")})

    # ---------- 成交 ----------
    def fill_pending(self, date: str, px_now: dict, at: str = "open"):
        """用 date 這天的開盤價（at=open）或收盤價（at=close）成交符合條件的預約單。
        先處理賣單（拿回現金），再處理買單。價格抓不到（停牌）的單留到下一天。"""
        keep, todo = [], []
        for o in self.d["pending"]:
            (todo if o.get("at", "open") == at and ready(o, date, at) else keep).append(o)
        for o in sorted(todo, key=lambda o: o["side"] != "sell"):
            px = px_now.get(o["code"])
            if px is None or not px > 0:
                keep.append(o)
                continue
            if o["side"] == "sell":
                self._sell(date, o["code"], o["shares"], px, o.get("note", ""), at)
            else:
                self._buy(date, o["code"], o.get("shares"), o.get("value"), px, o.get("note", ""), at)
        self.d["pending"] = keep

    def _buy(self, date, code, shares, value, px, note, at="open"):
        cash = self.d["cash"]
        if shares is None:  # 用金額下單：算出買得起的股數（零股，1 股為單位）
            budget = cash if value in (None, "all") else min(value, cash)
            shares = math.floor(budget / (px * (1 + C.COMMISSION_RATE * C.COMMISSION_DISCOUNT)))
        # 錢不夠就自動減少股數
        while shares > 0 and shares * px + commission(shares * px) > cash:
            shares -= 1
        if shares <= 0:
            self._log(date, "buy-rejected", code, 0, px, 0, 0, note or "現金不足", at=at)
            return
        amt = shares * px
        fee = commission(amt)
        pos, cost = self.d["positions"], self.d["cost"]
        old = pos.get(code, 0)
        cost[code] = (cost.get(code, 0) * old + amt + fee) / (old + shares)  # 平均成本（含手續費）
        pos[code] = old + shares
        self.d["cash"] = cash - amt - fee
        self._log(date, "buy", code, shares, px, fee, 0, note, at=at)

    def _sell(self, date, code, shares, px, note, at="open"):
        held = self.d["positions"].get(code, 0)
        shares = held if shares in (None, "all") else min(shares, held)
        if shares <= 0:
            self._log(date, "sell-rejected", code, 0, px, 0, 0, note or "沒有持股", at=at)
            return
        amt = shares * px
        fee, tax = commission(amt), sell_tax(code, amt)
        pnl = amt - fee - tax - self.d["cost"][code] * shares
        self.d["positions"][code] = held - shares
        if self.d["positions"][code] == 0:
            del self.d["positions"][code], self.d["cost"][code]
        self.d["cash"] += amt - fee - tax
        self._log(date, "sell", code, shares, px, fee, tax, note, pnl, at=at)

    def _log(self, date, side, code, shares, px, fee, tax, note, pnl=None, at="open"):
        t = {"date": date, "side": side, "code": code, "name": name_of(code), "shares": shares,
             "price": round(px, 2), "fee": fee, "tax": tax, "note": note, "at": at}
        if pnl is not None:
            t["realized_pnl"] = round(pnl)
        self.d["trades"].append(t)

    # ---------- 配息、分割 ----------
    def dividend(self, date, code, per_share):
        shares = self.d["positions"].get(code, 0)
        if shares <= 0:
            return
        gross = shares * per_share
        nhi = math.floor(gross * C.NHI_RATE) if gross >= C.NHI_THRESHOLD else 0
        self.d["cash"] += gross - nhi
        self.d["income"].append({"date": date, "code": code, "name": name_of(code),
                                 "type": "dividend", "per_share": per_share,
                                 "shares": shares, "amount": round(gross - nhi), "nhi": nhi})

    def split(self, date, code, ratio):
        shares = self.d["positions"].get(code, 0)
        if shares <= 0:
            return
        self.d["positions"][code] = math.floor(shares * ratio)
        self.d["cost"][code] /= ratio
        self.d["income"].append({"date": date, "code": code, "name": name_of(code),
                                 "type": "split", "ratio": ratio})

    # ---------- 市值 ----------
    def value(self, close_px: dict) -> float:
        return self.d["cash"] + sum(s * close_px.get(c, 0) for c, s in self.d["positions"].items())

    def mark(self, date, close_px):
        v = self.value(close_px)
        self.d["equity"].append({"date": date, "value": round(v)})
        return v


QUIZ_FILE = Path(__file__).with_name("quiz.json")


def load_quiz():
    if QUIZ_FILE.exists():
        return json.loads(QUIZ_FILE.read_text(encoding="utf-8"))
    return {"played": 0, "correct": 0, "my_return": 0.0, "always_buy_return": 0.0}


def save_quiz(q):
    QUIZ_FILE.write_text(json.dumps(q), encoding="utf-8")


def load_state():
    if STATE_FILE.exists():
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    return None


def save_state(state):
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(STATE_FILE)
