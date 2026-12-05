// 百萬模擬存摺：靜態版前端（資料由 GitHub Actions 產生在 data/）
const $ = (s, el = document) => el.querySelector(s);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const money = (n) => Math.round(n).toLocaleString("zh-TW");
const pct = (x, d = 2) => (x > 0 ? "+" : "") + (x * 100).toFixed(d) + "%";
const sign = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SIDE = { buy: "買進", sell: "賣出", "buy-rejected": "買進失敗", "sell-rejected": "賣出失敗" };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const charts = {};
let S = null, M = null, LAB = null, QUIZ = null, curHist = null, lastStamp = "";

async function getJSON(path, fresh = true) {
  const r = await fetch(path + (fresh ? `?t=${Date.now()}` : ""));
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- 圖表
if (window.ChartZoom) Chart.register(window.ChartZoom);
// 縮放後讓 Y 軸只看畫面裡的資料（不然拉近看最近幾年，線會被壓扁在上面）
function fitY(c) {
  const n = c.data.labels.length;
  const a = Math.max(0, Math.floor(c.options.scales.x.min ?? 0)), b = Math.min(n - 1, Math.ceil(c.options.scales.x.max ?? n - 1));
  let lo = Infinity, hi = -Infinity;
  for (const ds of c.data.datasets) for (let i = a; i <= b; i++) { const v = ds.data[i]; if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
  if (!isFinite(lo)) return;
  const log = c.options.scales.y.type === "logarithmic", pad = (hi - lo) * 0.06 || hi * 0.02;
  c.options.scales.y.min = log ? lo * 0.93 : lo - pad;
  c.options.scales.y.max = log ? hi * 1.07 : hi + pad;
}
function baseOptions(yFmt, { zoom = false, onChange = null } = {}) {
  const ink3 = css("--ink-3"), rule = css("--rule-soft");
  const o = {
    responsive: true, maintainAspectRatio: false, animation: false, normalized: true,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { position: "top", align: "start", labels: { color: css("--ink-2"), boxWidth: 14, boxHeight: 3 } },
      tooltip: { backgroundColor: css("--ink"), titleColor: css("--paper"), bodyColor: css("--paper"),
        callbacks: { label: (c) => c.parsed.y == null ? null : ` ${c.dataset.label}：${yFmt(c.parsed.y)}` } },
    },
    scales: {
      x: { ticks: { color: ink3, maxTicksLimit: innerWidth < 600 ? 4 : 7, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { color: css("--rule") } },
      y: { ticks: { color: ink3, callback: yFmt, includeBounds: false }, grid: { color: rule }, border: { display: false } },
    },
    elements: { point: { radius: 0, hoverRadius: 5 }, line: { borderWidth: 2, tension: 0 } },
  };
  const done = ({ chart }) => { fitY(chart); chart.update("none"); onChange?.(chart); };
  if (zoom) o.plugins.zoom = {
    pan: { enabled: true, mode: "x", onPanComplete: done },
    zoom: { wheel: { enabled: true, modifierKey: "ctrl" }, pinch: { enabled: true }, mode: "x", onZoomComplete: done },
    limits: { x: { minRange: 10 } },
  };
  return o;
}
function drawChart(id, cfg) {
  charts[id]?.destroy();
  charts[id] = new Chart(document.getElementById(id), cfg);
  return charts[id];
}
const series = (label, data, color, extra = {}) => ({ label, data, borderColor: color, backgroundColor: color, ...extra });

// 時間範圍按鈕：1月 / 3月 / 1年 / 3年 / 5年 / 10年 / 全部
const RANGES = [["1月", 1], ["3月", 3], ["1年", 12], ["3年", 36], ["5年", 60], ["10年", 120], ["全部", 0]];
function setupRanges(chartId, dates, initial = "全部", onChange = null) {
  const box = document.querySelector(`.ranges[data-for="${chartId}"]`);
  if (!box) return;
  const first = new Date(dates[0]), last = new Date(dates[dates.length - 1]);
  const months = (last - first) / (30.4 * 864e5);
  const opts = RANGES.filter(([, m]) => m === 0 || m < months * 1.15);
  box.innerHTML = opts.map(([l]) => `<button type="button" data-r="${l}">${l}</button>`).join("");
  const apply = (label) => {
    const m = RANGES.find((r) => r[0] === label)[1];
    const c = charts[chartId];
    if (!c) return;
    let min = 0;
    if (m) {
      const cut = new Date(last); cut.setMonth(cut.getMonth() - m);
      const iso = cut.toISOString().slice(0, 10);
      min = Math.max(0, dates.findIndex((d) => d >= iso));
    }
    c.options.scales.x.min = min; c.options.scales.x.max = dates.length - 1;
    fitY(c);
    c.update("none");
    onChange?.(c);
    box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.r === label));
  };
  box.onclick = (e) => { if (e.target.dataset.r) apply(e.target.dataset.r); };
  apply(opts.some((o) => o[0] === initial) ? initial : "全部");
}

// ---------------------------------------------------------------- 載入
async function load() {
  try {
    const [s, m] = await Promise.all([getJSON("data/site.json"), getJSON("data/market.json")]);
    if (s.built + m.fetched === lastStamp) return;  // 沒有新資料就不要重畫（保留你縮放的位置）
    lastStamp = s.built + m.fetched;
    S = s; M = m;
    render();
  } catch (e) {
    $("#statusText").textContent = "資料讀取失敗：" + e.message;
  }
}
function render() {
  renderStrip(); renderPassbook(); renderEquity(); renderMarket(); renderAI(); renderMe();
  if (!charts.longChart) showLong("TAIEX");
}

const issueURL = (title, cmd, extra = "") => `https://github.com/${S.repo}/issues/new?title=${encodeURIComponent("[模擬] " + title)}&body=${encodeURIComponent(
  "這是給模擬交易機器人的指令。直接按下方綠色按鈕送出就好，不用改內容。\n" + extra + "\n```json\n" + JSON.stringify(cmd) + "\n```\n")}`;

function renderStrip() {
  const t = M.quotes.find((q) => q.code === "TAIEX");
  $("#taiex").innerHTML = t
    ? `加權指數<span class="num">${t.price.toLocaleString("zh-TW", { maximumFractionDigits: 2 })}</span><span class="num ${sign(t.chg)}">${t.chg > 0 ? "▲" : t.chg < 0 ? "▼" : ""}${Math.abs(t.chg).toFixed(2)}（${pct(t.pct)}）</span><span class="muted small">${t.date}</span>`
    : "加權指數暫時抓不到";
  const st = S.status;
  $("#statusText").textContent = st.error ? `上次更新失敗：${st.error}` : `報價 ${M.fetched.slice(5)}・結算到 ${S.last_processed.slice(5)}`;
  $("#linkRefresh").href = `https://github.com/${S.repo}/actions/workflows/sim.yml`;
  $("#linkRefresh").title = "到 GitHub Actions 按 Run workflow 可以立刻更新";
  $("#builtAt").textContent = `網站產生於 ${S.built}。`;
}

function renderPassbook() {
  const A = S.accounts, keys = ["ai", "me", "bench"];
  const hasData = A.bench.equity.length > 0;
  const leader = hasData ? keys.reduce((a, b) => (A[b].value > A[a].value ? b : a)) : null;
  $("#passbook").innerHTML = keys.map((k) => {
    const a = A[k];
    return `<div class="pb-row">
      <span class="pb-swatch ${k}" style="background:var(--s-${k})"></span>
      <span class="pb-name">${esc(a.label)}</span>
      <span class="pb-value">${money(a.value)}</span>
      <div class="pb-sub"><span>現金 <span class="num">${money(a.cash)}</span>・持股 ${a.positions.length} 檔</span>
        <span class="num ${sign(a.pnl)}">${a.pnl >= 0 ? "+" : ""}${money(a.pnl)}（${pct(a.pnl_pct)}）</span></div>
      ${k === leader && a.pnl !== 0 ? `<span class="seal" aria-label="目前領先">領先</span>` : ""}
    </div>`;
  }).join("");
  $("#since").textContent = `${S.start_date} 收盤後開始・每本起始 ${money(S.config.start_cash)} 元`;
}

function renderEquity() {
  const A = S.accounts;
  const empty = A.bench.equity.length === 0;
  $("#equityEmpty").hidden = !empty;
  $("#equityChart").parentElement.hidden = empty;
  if (empty) return;
  const labels = [S.start_date, ...A.bench.equity.map((e) => e.date)];
  const line = (k) => [S.config.start_cash, ...A[k].equity.map((e) => e.value)];
  drawChart("equityChart", { type: "line", data: { labels, datasets: [
    series("AI 帳戶", line("ai"), css("--s-ai")),
    series("我的帳戶", line("me"), css("--s-me")),
    series(A.bench.label, line("bench"), css("--s-bench"), { borderDash: [5, 4] }),
  ] }, options: baseOptions((v) => (v / 10000).toFixed(1) + " 萬", { zoom: true }) });
  setupRanges("equityChart", labels);
}

// ---------------------------------------------------------------- 長期走勢
const histCache = {};
async function showLong(code) {
  const name = code === "TAIEX" ? "加權指數" : (S.names[code] || code);
  $("#longTitle").textContent = `${name}${code === "TAIEX" ? "" : " " + code} 長期走勢`;
  let h;
  try { h = histCache[code] ||= await getJSON(`data/history/${code}.json`, false); }
  catch { $("#longNote").textContent = "這檔沒有長期資料。"; return; }
  curHist = h;
  $("#longNote").textContent = code === "TAIEX" ? "" : "價格已調整股票分割，但沒有加回股利，所以除息日會看到小缺口。";
  const ds = [series(name, h.c, css("--ink-2"), { borderWidth: 1.5 })];
  // 三個帳戶在這檔股票的買賣點
  const idx = Object.fromEntries(h.d.map((d, i) => [d, i]));
  for (const [k, color, label] of [["ai", "--s-ai", "AI"], ["me", "--s-me", "我"]]) {
    for (const side of ["buy", "sell"]) {
      const pts = h.d.map(() => null);
      let any = false;
      for (const t of S.accounts[k].trades) if (t.code === code && t.side === side && idx[t.date] != null) { pts[idx[t.date]] = t.price; any = true; }
      if (any) ds.push({ type: "line", label: `${label}${SIDE[side]}`, data: pts, showLine: false, borderColor: css("--paper"),
        backgroundColor: css(color), pointRadius: 7, pointHoverRadius: 9, pointBorderWidth: 2, pointStyle: side === "buy" ? "triangle" : "rectRot" });
    }
  }
  const o = baseOptions((v) => v.toLocaleString("zh-TW", { maximumFractionDigits: 2 }), { zoom: true, onChange: (c) => longStats(c, h) });
  o.plugins.legend.display = ds.length > 1;
  drawChart("longChart", { type: "line", data: { labels: h.d, datasets: ds }, options: o });
  setupRanges("longChart", h.d, "5年", (c) => longStats(c, h));
}
function longStats(chart, h) {
  const a = Math.max(0, Math.round(chart.scales.x.min)), b = Math.min(h.c.length - 1, Math.round(chart.scales.x.max));
  const seg = h.c.slice(a, b + 1);
  const yrs = (new Date(h.d[b]) - new Date(h.d[a])) / (365.25 * 864e5);
  const tot = h.c[b] / h.c[a] - 1;
  let peak = seg[0], dd = 0;
  for (const v of seg) { peak = Math.max(peak, v); dd = Math.min(dd, v / peak - 1); }
  $("#longStats").innerHTML = `${h.d[a]} → ${h.d[b]}：漲跌 <span class="num ${sign(tot)}">${pct(tot, 1)}</span>` +
    (yrs > 1 ? `，年化 <span class="num">${pct((1 + tot) ** (1 / yrs) - 1, 1)}</span>` : "") +
    `，期間最大回檔 <span class="num down">${pct(dd, 1)}</span>（不含股利）`;
}


// ---------------------------------------------------------------- 盤勢
function renderMarket() {
  const id = M.intraday || [];
  $("#intradayNote").textContent = id.length ? `最近一個交易日盤中走勢（每 5 分鐘）・抓取時間 ${M.fetched}` : "盤中資料暫時抓不到";
  if (id.length) {
    const up = id[id.length - 1].v >= id[0].v;
    const o = baseOptions((v) => Math.round(v).toLocaleString("zh-TW"));
    o.plugins.legend.display = false;
    drawChart("intradayChart", { type: "line", data: { labels: id.map((p) => p.t), datasets: [series("加權指數", id.map((p) => p.v), css(up ? "--up" : "--down"))] }, options: o });
  }
  const stocks = M.quotes.filter((q) => q.kind !== "index");
  const sorted = stocks.filter((q) => q.kind === "stock").sort((a, b) => b.pct - a.pct);
  const li = (q) => `<li data-code="${q.code}"><span>${esc(q.name)}<span class="code">${q.code}</span></span><span class="num ${sign(q.pct)}">${pct(q.pct)}</span></li>`;
  $("#movers").innerHTML = `<ul aria-label="漲最多">${sorted.slice(0, 5).map(li).join("")}</ul><ul aria-label="跌最多">${sorted.slice(-5).reverse().map(li).join("")}</ul>`;
  $("#quoteTable").innerHTML = `<thead><tr><th>股票</th><th class="r">價格</th><th class="r">漲跌</th><th class="r">漲跌幅</th></tr></thead><tbody>` +
    `<tr data-code="TAIEX"><td>加權指數</td><td class="r num">${M.quotes.find((q) => q.code === "TAIEX")?.price.toLocaleString("zh-TW") ?? "—"}</td><td></td><td></td></tr>` +
    stocks.map((q) => `<tr data-code="${q.code}"><td>${esc(q.name)}<span class="code">${q.code}</span></td><td class="r num">${q.price.toLocaleString("zh-TW")}</td>
      <td class="r num ${sign(q.chg)}">${q.chg > 0 ? "+" : ""}${q.chg.toFixed(2)}</td><td class="r num ${sign(q.pct)}">${pct(q.pct)}</td></tr>`).join("") + "</tbody>";
}
function openLong(code) {
  showTab("market");
  showLong(code);
  $(".long").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// ---------------------------------------------------------------- AI
const STATE_TXT = { done: "完成", running: "進行中", waiting: "等待" };
function renderAI() {
  const ai = S.ai, d = S.config.days_to_rebalance;
  $("#aiCadence").textContent = d === null ? "AI 還沒做過第一次選股。" :
    d === 0 ? "下一次每日結算就會重新選股。" : `AI 每 ${S.config.rebalance} 個交易日重新選股一次，再過 ${d} 個交易日輪到下一次。`;
  $("#pipeline").innerHTML = ai.pipeline.map((p) => `<li class="${p.status}">
    <span class="t">${esc(p.title)}</span><span class="state">${STATE_TXT[p.status]}${p.time ? "・" + p.time : ""}</span>
    <p class="d">${esc(p.desc)}</p>${p.detail ? `<p class="detail">${esc(p.detail)}</p>` : ""}</li>`).join("");
  $("#btnForceAI").href = issueURL("AI 重新選股", { action: "ai" });
  const picks = ai.picks || [];
  const max = Math.max(...picks.map((p) => Math.abs(p.score)), 0.0001);
  $("#scoreTable").innerHTML = picks.length ? `<thead><tr><th>名次</th><th>股票</th><th class="r">分數</th><th style="width:22%"></th><th class="r">近 1 月</th><th class="r">近 3 月</th></tr></thead><tbody>` +
    picks.map((p) => `<tr data-code="${p.code}" class="${p.chosen ? "chosen" : ""}"><td class="num">${p.chosen ? `<span class="mini-seal" aria-label="選中">選</span>` : p.rank}</td>
      <td>${esc(p.name)}<span class="code">${p.code}</span></td><td class="r num">${p.score.toFixed(2)}</td>
      <td><div class="bar ${p.score < 0 ? "neg" : ""}" style="width:${(Math.abs(p.score) / max) * 100}%"></div></td>
      <td class="r num ${sign(p.r20)}">${pct(p.r20, 1)}</td><td class="r num ${sign(p.r60)}">${pct(p.r60, 1)}</td></tr>`).join("") + "</tbody>"
    : `<tbody><tr><td class="empty">AI 還沒打過分數。</td></tr></tbody>`;
  $("#aiBook").innerHTML = bookHTML(S.accounts.ai, false);
}

function bookHTML(a, cancellable) {
  const pos = a.positions.length ? `<table class="ledger clickable"><caption>持股</caption><thead><tr><th>股票</th><th class="r">股數</th><th class="r">成本</th><th class="r">現價</th><th class="r">市值</th><th class="r">損益</th></tr></thead><tbody>` +
    a.positions.map((p) => `<tr data-code="${p.code}"><td>${esc(p.name)}<span class="code">${p.code}</span></td><td class="r num">${money(p.shares)}</td><td class="r num">${p.cost.toFixed(2)}</td>
      <td class="r num">${p.price}</td><td class="r num">${money(p.value)}</td><td class="r num ${sign(p.pnl)}">${p.pnl >= 0 ? "+" : ""}${money(p.pnl)}<br><span class="small">${pct(p.pnl_pct)}</span></td></tr>`).join("") + "</tbody></table>"
    : `<p class="empty small">還沒有持股。</p>`;
  const pend = a.pending.length ? `<table class="ledger"><caption>等待成交的預約單（下一個交易日開盤）</caption><tbody>` +
    a.pending.map((o) => `<tr><td class="${o.side === "buy" ? "up" : "down"}">${SIDE[o.side]}</td><td>${esc(o.name)}<span class="code">${esc(o.code)}</span></td>
      <td class="r num">${o.shares ? money(o.shares) + " 股" : o.value === "all" ? "全部現金" : "約 " + money(o.value) + " 元"}</td>
      <td class="small muted">${esc(o.note)}</td>${cancellable ? `<td><a class="linkbtn" target="_blank" rel="noopener" href="${issueURL(`取消預約單 ${o.id}`, { action: "cancel", id: o.id }, `取消：${SIDE[o.side]} ${o.name} ${o.shares} 股`)}">取消</a></td>` : ""}</tr>`).join("") + "</tbody></table>" : "";
  const tr = a.trades.length ? `<table class="ledger"><caption>交易紀錄</caption><thead><tr><th>日期</th><th>動作</th><th>股票</th><th class="r">股數</th><th class="r">價格</th><th class="r">手續費＋稅</th><th class="r">實現損益</th></tr></thead><tbody>` +
    a.trades.map((t) => `<tr><td class="num">${t.date.slice(5)}</td><td class="${t.side.startsWith("buy") ? "up" : "down"}">${SIDE[t.side]}</td>
      <td>${esc(t.name)}${t.note ? `<br><span class="small muted">${esc(t.note)}</span>` : ""}</td><td class="r num">${money(t.shares)}</td><td class="r num">${t.price}</td>
      <td class="r num">${money(t.fee + t.tax)}</td><td class="r num ${sign(t.realized_pnl || 0)}">${t.realized_pnl != null ? money(t.realized_pnl) : ""}</td></tr>`).join("") + "</tbody></table>" : "";
  const inc = a.income.length ? `<table class="ledger"><caption>股利與分割</caption><tbody>` +
    a.income.map((x) => `<tr><td class="num">${x.date}</td><td>${esc(x.name)}</td><td>${x.type === "dividend" ? `每股 ${x.per_share} 元 × ${money(x.shares)} 股` : `1 股變 ${x.ratio} 股`}</td>
      <td class="r num up">${x.type === "dividend" ? "+" + money(x.amount) : ""}</td></tr>`).join("") + "</tbody></table>" : "";
  return `<div class="table-scroll">${pos}</div><div class="table-scroll">${pend}</div><div class="table-scroll">${tr}</div><div class="table-scroll">${inc}</div>`;
}
function renderMe() { $("#meBook").innerHTML = bookHTML(S.accounts.me, true); }

// ---------------------------------------------------------------- 下單（產生 GitHub issue）
function feeOf(amount) { return Math.max(S.config.min_fee, Math.floor(amount * S.config.commission * S.config.discount)); }
function estimate() {
  const f = $("#orderForm");
  const code = f.code.value.trim().toUpperCase(), shares = +f.shares.value, side = f.side.value;
  if (!code || !(shares > 0)) { $("#estimate").textContent = ""; return; }
  const q = M.quotes.find((x) => x.code === code);
  const name = S.names[code] || q?.name;
  if (!q) { $("#estimate").textContent = name ? `${name}：成交時用開盤價計算。` : `${code} 不在常用清單裡，送出後系統會確認代號是否存在。`; return; }
  const amt = shares * q.price, fee = feeOf(amt);
  const tax = side === "sell" ? Math.floor(amt * (code.startsWith("00") ? S.config.tax_etf : S.config.tax_stock)) : 0;
  const cash = S.accounts.me.cash;
  $("#estimate").innerHTML = `${esc(q.name)} 最近價 <span class="num">${q.price}</span> 元，${money(shares)} 股約 <span class="num">${money(amt)}</span> 元<br>` +
    `手續費 <span class="num">${fee}</span> 元${side === "sell" ? `、證交稅 <span class="num">${tax}</span> 元，實拿約 <span class="num">${money(amt - fee - tax)}</span> 元` : `，總共約 <span class="num">${money(amt + fee)}</span> 元`}` +
    (side === "buy" && amt + fee > cash ? `<br><span class="up">現金只有 ${money(cash)} 元，不夠喔</span>` : "") +
    (side === "sell" && (S.accounts.me.positions.find((p) => p.code === code)?.shares || 0) < shares ? `<br><span class="up">你沒有這麼多股可以賣</span>` : "");
}
function submitOrder(ev) {
  ev.preventDefault();
  const f = ev.target;
  const code = f.code.value.trim().toUpperCase(), shares = Math.floor(+f.shares.value), side = f.side.value;
  const note = f.note.value.trim().slice(0, 300);
  const name = S.names[code] || code;
  const url = issueURL(`${SIDE[side]} ${name} ${shares} 股`, { action: side, code, shares, note }, `${SIDE[side]} ${name}（${code}）${shares} 股`);
  window.open(url, "_blank", "noopener");
  $("#orderMsg").textContent = `已打開 GitHub。在那邊按送出之後，幾分鐘內就會出現在下面的「等待成交的預約單」。`;
}

// ---------------------------------------------------------------- 回測實驗室（事先算好）
async function initLab() {
  if (!LAB) {
    $("#labMsg").textContent = "讀取回測資料…";
    try { LAB = await getJSON("data/lab.json", false); } catch (e) { $("#labMsg").textContent = "回測資料讀取失敗：" + e.message; return; }
  }
  $("#labMsg").textContent = `回測資料計算於 ${LAB.generated}，每月更新一次。`;
  showLab();
}
function showLab() {
  const f = $("#labForm"), ex = f.ex.checked ? 1 : 0;
  const r = LAB.runs[`${f.sy.value}-${f.top.value}-${f.reb.value}-${ex}`], b = LAB.base[`${f.sy.value}-${ex}`];
  if (!r || !b) return;
  $("#labResult").hidden = false;
  const o = baseOptions((v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + " 百萬" : (v / 1e4).toFixed(0) + " 萬"), { zoom: true });
  o.scales.y.type = "logarithmic";
  const yLab = o.scales.y.ticks.callback;
  o.scales.y.ticks.callback = (v) => { const m = v / 10 ** Math.floor(Math.log10(v)); return [1, 2, 5].some((x) => Math.abs(m - x) < 1e-6) ? yLab(v) : ""; };
  drawChart("labChart", { type: "line", data: { labels: b.dates, datasets: [
    series(`AI 選股（前 ${f.top.value} 名）`, r.ai, css("--s-ai")),
    series(`買 ${S.config.benchmark} 放著`, b.bench, css("--s-bench"), { borderDash: [5, 4] }),
    series("股票池平均買（參考）", b.ew, css("--s-bench"), { borderWidth: 1, borderDash: [1, 3] }),
  ] }, options: o });
  setupRanges("labChart", b.dates);
  const rows = Object.keys(r.stats);
  const cols = [[r.stats, "AI 選股"], [b.stats_bench, "買 0050"], [b.stats_ew, "股票池平均"]];
  $("#labStats").innerHTML = `<caption>100 萬的結果（已扣手續費與稅）</caption><thead><tr><th></th>${cols.map((c) => `<th class="r">${c[1]}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((k) => `<tr><td>${k}</td>${cols.map((c) => `<td class="r num">${c[0][k]}</td>`).join("")}</tr>`).join("") + "</tbody>";
  $("#labYearly").innerHTML = `<caption>每年報酬</caption><thead><tr><th>年</th><th class="r">AI</th><th class="r">0050</th><th class="r">誰贏</th></tr></thead><tbody>` +
    b.years.map((y, i) => `<tr><td class="num">${y}</td><td class="r num ${sign(r.yearly[i])}">${pct(r.yearly[i], 1)}</td><td class="r num ${sign(b.yearly_bench[i])}">${pct(b.yearly_bench[i], 1)}</td><td class="r">${r.yearly[i] > b.yearly_bench[i] ? "AI" : "0050"}</td></tr>`).join("") + "</tbody>";
  const lose = b.years.filter((_, i) => r.yearly[i] < b.yearly_bench[i]).length;
  $("#labLesson").innerHTML = `<p>這段期間 AI 總共付了 <strong>${money(r.fees)} 元</strong>的手續費和稅，${b.years.length} 年裡有 <strong>${lose} 年</strong>輸給 0050。</p>` +
    (ex ? `<p>你拿掉了「後來才大漲」的股票（${LAB.later_winners.join("、")}），AI 也只用剩下的股票重新訓練。成績變差多少，就是用今天名單回測時被<strong>倖存者偏差</strong>灌水的部分。</p>`
      : `<p>注意：股票池是用<strong>今天</strong>的大型股名單，裡面有後來才大漲的公司（例如世芯、奇鋐、緯穎），當年的 AI 不可能知道。勾選上面的選項比較看看。</p>`) +
    `<p>也要小心：一直換設定、只留成績最好的那組，大多只是挑到運氣好的組合（這叫<strong>過度擬合</strong>），拿去用在未來通常會變差。</p>` +
    `<p>回測只是參考。真正的考驗是上面那三本存摺：從今天開始、AI 和你都不知道未來的情況下，誰比較好。</p>`;
}

// ---------------------------------------------------------------- 猜漲跌：線索 + 揭曉後分析
let q = null;
async function newQuiz() {
  if (!QUIZ) {
    $("#quizClues").textContent = "讀取題庫…";
    QUIZ = await getJSON("data/quiz.json", false);
  }
  const seen = new Set(store.get("quizSeen", []));
  let pool = QUIZ.questions.map((_, i) => i).filter((i) => !seen.has(i));
  if (!pool.length) { store.set("quizSeen", []); pool = QUIZ.questions.map((_, i) => i); }
  const i = pool[Math.floor(Math.random() * pool.length)];
  q = { ...QUIZ.questions[i], idx: i };
  $("#quizReveal").hidden = true; $("#btnNextQuiz").hidden = true; $("#quizActions").hidden = false;
  drawQuiz(false); renderClues(); renderQuizScore();
}

function drawQuiz(reveal) {
  const n = q.hist.length, f = reveal ? q.fut.length - 1 : 0;
  const labels = [...q.hist.map((_, i) => i - n + 1), ...Array.from({ length: f }, (_, i) => i + 1)];
  const pad = (arr) => [...arr, ...Array(f).fill(null)];
  const o = baseOptions((v) => v.toFixed(0));
  o.scales.x.ticks.callback = function (v) { const l = this.getLabelForValue(v); return l == 0 ? "出題日" : l + " 天"; };
  o.plugins.tooltip.callbacks.label = (c) => c.parsed.y == null ? null : ` ${c.dataset.label}：${c.parsed.y.toFixed(1)}`;
  const ds = [
    series("股價（出題日 = 100）", pad(q.hist), css("--ink")),
    series("月線（20 天平均）", pad(q.ma20), css("--s-ai"), { borderWidth: 1.2 }),
    series("季線（60 天平均）", pad(q.ma60), css("--s-me"), { borderWidth: 1.2 }),
    series("0050 大盤", pad(q.bench), css("--s-bench"), { borderWidth: 1.2, borderDash: [4, 3] }),
  ];
  if (reveal) {
    const end = q.fut[q.fut.length - 1];
    ds.push(series("之後 20 天", [...Array(n - 1).fill(null), ...q.fut], css(end >= 100 ? "--up" : "--down"), { borderWidth: 2.5 }));
    ds.push(series("0050 之後", [...Array(n - 1).fill(null), ...q.fut_bench], css("--s-bench"), { borderWidth: 1.2, borderDash: [4, 3], }));
  }
  drawChart("quizChart", { type: "line", data: { labels, datasets: ds }, options: o });
}

function clueList() {
  const c = q.clues;
  const item = (good, text, why) => ({ good, text, why });
  return [
    item(c.r20 > 0, `近 1 個月 <span class="num ${sign(c.r20)}">${pct(c.r20, 1)}</span>`, "短期動能"),
    item(c.r60 > 0, `近 3 個月 <span class="num ${sign(c.r60)}">${pct(c.r60, 1)}</span>`, "中期動能：過去漲的股票，接下來一段時間稍微比較容易繼續漲（動能效應），但很常失靈"),
    item(c.above20, c.above20 ? "股價在月線上面" : "股價跌破月線", "最近 20 天平均成本以上 = 短線買的人大多賺錢"),
    item(c.above60, c.above60 ? "股價在季線上面" : "股價跌破季線", "季線常被當作中期趨勢的分界"),
    item(c.from_high > -0.1, `離半年最高點 <span class="num">${pct(c.from_high, 1)}</span>`, "很接近高點代表趨勢強；離很遠代表曾經大跌"),
    item(null, `波動度（年化）<span class="num">${pct(c.vol, 0)}</span>`, "數字越大，一個月內上下震盪越大，猜錯的代價也越大"),
    item(c.mkt_above60, `大盤（0050）近 3 個月 <span class="num ${sign(c.mkt_r60)}">${pct(c.mkt_r60, 1)}</span>，${c.mkt_above60 ? "在季線上" : "在季線下"}`, "大部分股票會跟著大盤走，大盤是最大的影響因素"),
  ];
}
function renderClues() {
  const list = clueList();
  const b = q.base;
  $("#quizClues").innerHTML = `<ul class="clues">${list.map((x) => `<li><span class="dot ${x.good === null ? "" : x.good ? "up-bg" : "down-bg"}" aria-hidden="true"></span>
      <span>${x.text}<br><span class="small muted">${x.why}</span></span></li>`).join("")}</ul>` +
    (b.p_up != null ? `<div class="base small"><strong>歷史經驗：</strong>出題日以前，跟這次「季線、近 3 月漲跌、大盤位置」一樣的情況出現過
      <span class="num">${money(b.n)}</span> 次，20 天後上漲的有 <strong class="num">${(b.p_up * 100).toFixed(0)}%</strong>，平均 <span class="num ${sign(b.mean)}">${pct(b.mean, 1)}</span>。
      <br><span class="muted">就算是最好的情況，通常也只有 6–7 成。這就是為什麼不能只靠技術線型。</span></div>` : "");
}

function answer(choice) {
  const buy = choice === "buy", up = q.ret > 0;
  const correct = buy === up, beat = q.ret > q.bench_ret, aiCorrect = q.ai.buy === beat;
  const z = store.get("quizScore", { played: 0, me: 0, ai: 0, up: 0, my_ret: 0, all_ret: 0 });
  z.played++; z.me += correct; z.ai += aiCorrect; z.up = (z.up || 0) + up; z.my_ret += buy ? q.ret : 0; z.all_ret += q.ret;
  store.set("quizScore", z);
  store.set("quizSeen", [...store.get("quizSeen", []), q.idx]);
  $("#quizActions").hidden = true;
  drawQuiz(true);
  renderQuizScore();
  const news = (d) => {
    const t = new Date(d), from = new Date(t - 3 * 864e5), to = new Date(+t + 864e5);
    const f = (x) => `${x.getMonth() + 1}/${x.getDate()}/${x.getFullYear()}`;
    return `https://www.google.com/search?q=${encodeURIComponent(q.name + " 股價")}&tbs=cdr:1,cd_min:${encodeURIComponent(f(from))},cd_max:${encodeURIComponent(f(to))}`;
  };
  const list = clueList().filter((x) => x.good !== null);
  const bull = list.filter((x) => x.good).length;
  const marketShare = Math.abs(q.market_part) / (Math.abs(q.market_part) + Math.abs(q.own_part) || 1);
  $("#quizReveal").hidden = false;
  $("#quizReveal").innerHTML = `
    <p class="verdict"><strong>${correct ? "猜對了" : "猜錯了"}。</strong>這是 <strong>${esc(q.name)}（${q.code}）</strong>，出題日 ${q.date}。
      接下來 20 個交易日 <span class="num ${sign(q.ret)}">${pct(q.ret, 1)}</span>，同期 0050 <span class="num ${sign(q.bench_ret)}">${pct(q.bench_ret, 1)}</span>。</p>
    <h3>為什麼會這樣走？</h3>
    <table class="ledger decomp"><tbody>
      <tr><td>大盤帶動的部分（估計）</td><td class="r num ${sign(q.market_part)}">${pct(q.market_part, 1)}</td></tr>
      <tr><td>這檔股票自己的部分</td><td class="r num ${sign(q.own_part)}">${pct(q.own_part, 1)}</td></tr>
      <tr><td><strong>合計</strong></td><td class="r num ${sign(q.ret)}"><strong>${pct(q.ret, 1)}</strong></td></tr>
    </tbody></table>
    <p class="small">這檔股票過去半年的 <strong>beta 是 ${q.beta}</strong>：大盤漲 1%，它平均跟著動 ${q.beta}%。所以 0050 ${pct(q.bench_ret, 1)} 時，預期它會動 ${pct(q.market_part, 1)}，剩下的就是公司自己的因素。
      ${marketShare > 0.6 ? "這次<strong>主要是大盤帶動</strong>，猜對大盤方向就猜對了大半。" : marketShare < 0.35 ? "這次<strong>主要是公司自己的因素</strong>（財報、營收、產業消息…），光看線型很難猜到。" : "這次大盤和公司自己的因素都有影響。"}</p>
    <h3>線索準不準？</h3>
    <p class="small">出題日 ${list.length} 個方向性線索裡，<strong>${bull} 個偏多</strong>、${list.length - bull} 個偏空，
      ${bull > list.length / 2 ? "整體偏多" : bull < list.length / 2 ? "整體偏空" : "多空各半"}，結果${up ? "上漲" : "下跌"}，
      ${(bull > list.length / 2) === up && bull !== list.length / 2 ? "這次線索是對的。" : "這次線索沒說中。"}
      ${q.base.p_up != null ? `歷史經驗是 ${(q.base.p_up * 100).toFixed(0)}% 會漲。` : ""}</p>
    <p class="small"><strong>AI 當時的看法：</strong>在 ${q.ai.n} 檔裡排第 ${q.ai.rank} 名，${q.ai.buy ? "認為它會跑贏其他股票（前半段）" : "認為它會輸給其他股票（後半段）"}。
      結果它${beat ? "跑贏" : "輸給"} 0050，${aiCorrect ? "這次 AI 對了" : "這次 AI 錯了"}。
      注意 AI 預測的是「贏不贏大盤」，不是單純漲或跌。它只用出題日以前的資料訓練。</p>
    <h3>變化最大的 3 天</h3>
    <table class="ledger"><thead><tr><th>日期</th><th class="r">${esc(q.name)}</th><th class="r">0050</th><th></th></tr></thead><tbody>
      ${q.big_days.map((d) => `<tr><td class="num">${d.date}</td><td class="r num ${sign(d.r)}">${pct(d.r, 1)}</td><td class="r num ${sign(d.m)}">${pct(d.m, 1)}</td>
        <td class="small">${Math.abs(d.r - d.m) > 0.025 ? "跟大盤不同步，可能有公司消息" : "跟著大盤動"}・<a href="${news(d.date)}" target="_blank" rel="noopener">查那幾天的新聞</a></td></tr>`).join("")}
    </tbody></table>
    <p class="small muted">「大盤帶動」是用過去半年的關係估計出來的，不是精確答案。真正的原因要看新聞和公司公告。</p>`;
  $("#btnNextQuiz").hidden = false;
}
function renderQuizScore() {
  const z = store.get("quizScore", { played: 0, me: 0, ai: 0, my_ret: 0, all_ret: 0 });
  const r = (n) => (z.played ? ((n / z.played) * 100).toFixed(0) + "%" : "—");
  $("#quizScore").innerHTML = `<div class="score-grid">
    <div>玩了幾題<span class="num">${z.played}</span></div>
    <div>你的答對率<span class="num">${r(z.me)}</span></div>
    <div>AI 猜「會不會贏大盤」的答對率<span class="num">${r(z.ai)}</span></div>
    <div>一直猜會漲的答對率<span class="num">${r(z.up || 0)}</span></div>
    <div>你的累積報酬<span class="num ${sign(z.my_ret)}">${pct(z.my_ret, 1)}</span></div>
    <div>每題都買的累積報酬<span class="num ${sign(z.all_ret)}">${pct(z.all_ret, 1)}</span></div></div>
    <p class="small">玩個 30 題以上再比。如果你和 AI 都在 50% 附近，代表短期漲跌真的很難猜；如果「每題都買」的報酬比你高，代表挑時機反而讓你少賺。</p>`;
}

// ---------------------------------------------------------------- 給 AI 小老師的帳戶摘要
function accountSummary() {
  const A = S.accounts, lines = [`資料日期：結算到 ${S.last_processed}，報價 ${M.fetched}（起始日 ${S.start_date}，每本 100 萬）`];
  for (const k of ["ai", "me", "bench"]) {
    const a = A[k];
    lines.push(`\n【${a.label}】總值 ${money(a.value)} 元（${pct(a.pnl_pct)}），現金 ${money(a.cash)} 元`);
    for (const p of a.positions) lines.push(`- ${p.name}(${p.code}) ${p.shares} 股，成本 ${p.cost}，現價 ${p.price}，市值 ${money(p.value)}，損益 ${pct(p.pnl_pct)}`);
    for (const o of a.pending) lines.push(`- 預約單：${SIDE[o.side]} ${o.name} ${o.shares ? o.shares + " 股" : "約 " + o.value + " 元"}${o.note ? "（理由：" + o.note + "）" : ""}`);
    for (const t of a.trades.slice(0, 5)) if (t.note && k === "me") lines.push(`- 最近交易 ${t.date} ${SIDE[t.side]} ${t.name}，理由：${t.note}`);
  }
  const picks = (S.ai.picks || []).filter((p) => p.chosen).map((p) => p.name).join("、");
  if (picks) lines.push(`\nAI 最近一次選股：${picks}`);
  return lines.join("\n");
}
$("#btnCopyCtx").addEventListener("click", async () => {
  const text = accountSummary();
  try { await navigator.clipboard.writeText(text); $("#copyMsg").textContent = "已複製，打開小老師後貼上"; }
  catch { $("#copyMsg").textContent = "瀏覽器不讓複製，請手動選取"; console.log(text); }
});

// ---------------------------------------------------------------- 分頁與事件
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "tab-" + name));
  store.set("tab", name);
  if (name === "quiz" && !q) newQuiz().catch((e) => ($("#quizClues").textContent = "題庫讀取失敗：" + e.message));
  if (name === "lab") initLab();
  Object.values(charts).forEach((c) => c.resize());
}
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.addEventListener("click", (e) => {
  const row = e.target.closest("[data-code]");
  if (row && !e.target.closest("a") && S) openLong(row.dataset.code);
});
$("#orderForm").addEventListener("input", estimate);
$("#orderForm").addEventListener("submit", submitOrder);
$("#labForm").addEventListener("change", showLab);
$("#quizActions").addEventListener("click", (e) => { const c = e.target.dataset.choice; if (c && q) answer(c); });
$("#btnNextQuiz").addEventListener("click", newQuiz);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (S) { Object.keys(charts).forEach((k) => { charts[k].destroy(); delete charts[k]; }); render(); } });

showTab(store.get("tab", "market"));
load();
setInterval(load, 5 * 60 * 1000);
