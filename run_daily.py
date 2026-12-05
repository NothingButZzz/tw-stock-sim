"""不開網站也能更新：python run_daily.py   （加 --ai 會強制 AI 重新選股）"""
import sys
import engine
from ledger import load_state

sys.stdout.reconfigure(encoding="utf-8")
engine.reset_busy()
engine.update(force_ai="--ai" in sys.argv)
st = load_state()
print(st["status"])
for k, a in st["accounts"].items():
    eq = a["equity"][-1]["value"] if a["equity"] else a["cash"]
    print(f"{a['label']:<10} 價值 {eq:>12,}  現金 {a['cash']:>12,.0f}  持股 {a['positions']}  預約單 {len(a['pending'])}")
print("AI 選股：", [p["name"] for p in st["ai"]["picks"] if p["chosen"]])
