// 百萬模擬存摺：前端（靜態網站，資料由 GitHub Actions 產生在 data/）
"use strict";

// ================================================================ 小工具
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const NF0 = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 2 });
const money = (n) => NF0.format(Math.round(n));
const price = (n) => (n == null ? "—" : NF2.format(n));
const MINUS = "−";
const pct = (x, d = 2) => (x == null || !isFinite(x) ? "—" : (x > 0 ? "+" : x < 0 ? MINUS : "") + Math.abs(x * 100).toFixed(d) + "%");
const signed = (n) => (n > 0 ? "+" : n < 0 ? MINUS : "") + money(Math.abs(n));
const sign = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const md = (iso) => (iso ? `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : "—");
const ymd = (iso) => (iso ? `${iso.slice(0, 4)}/${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : "—");
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SIDE = { buy: "買進", sell: "賣出", "buy-rejected": "買進失敗", "sell-rejected": "賣出失敗" };
const AT = { open: "開盤", close: "收盤" };
const atOf = (o) => (o.at === "close" ? "close" : "open");
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// 台北時間（用 Intl，不靠裝置時區）
function tpeNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t)?.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hm: (+g("hour") % 24) * 60 + +g("minute"), wd: g("weekday") };
}

async function getJSON(path, fresh = true) {
  const r = await fetch(path + (fresh ? `?t=${Date.now()}` : ""));
  if (!r.ok) throw new Error(`${path}（${r.status}）`);
  return r.json();
}

// ================================================================ 狀態
let S = null, M = null, LAB = null, QUIZ = null, DCA = null, lastStamp = "";
let Q = {}, SECTOR_OF = {};
const hist = {};
const charts = {};
const PAGES = ["overview", "market", "ai", "me", "learn"];
const SUBS = ["dca", "lab", "quiz", "glossary", "guide"];
let route = { page: "overview", sub: "dca" };
let dirty = new Set();
let renderedPlayer = null;

const nameOf = (c) => (c === "TAIEX" ? "加權指數" : S?.names?.[c] || Q[c]?.name || c);
const sectorOf = (c) => (c === "TAIEX" ? "指數" : SECTOR_OF[c] || (c.startsWith("00") ? "ETF" : ""));

// 存摺：AI、每位玩家、0050。顏色跟著存摺走（不跟排名），玩家清單來自 config.PLAYERS
const SERIES = { ai: "--s-ai", me: "--s-me", p2: "--s-p2", bench: "--s-bench" };
const players = () => S.players || [{ key: "me", label: "我的帳戶", short: "我" }];
const acctKeys = () => ["ai", ...players().map((p) => p.key), "bench"].filter((k) => S.accounts[k]);
const colorOf = (k) => SERIES[k] || "--s-bench";
const playerOf = (k) => players().find((p) => p.key === k);
const shortOf = (k) => (k === "ai" ? "AI" : k === "bench" ? S.config.benchmark : playerOf(k)?.short || k);
function curPlayer() {  // 「我的帳戶」頁現在看的是哪一本：網址 #me/p2 優先，其次是上次選的
  const want = (route.page === "me" && route.player) || store.get("player", "me");
  return playerOf(want) && S.accounts[want] ? want : players()[0].key;
}
const issueURL = (title, cmd, extra = "") => `https://github.com/${S.repo}/issues/new?title=${encodeURIComponent("[模擬] " + title)}&body=${encodeURIComponent(
  "這是給模擬交易機器人的指令。直接按下方綠色按鈕送出就好，不用改內容。\n" + extra + "\n```json\n" + JSON.stringify(cmd) + "\n```\n")}`;

async function loadHist(code) {
  if (!hist[code]) hist[code] = getJSON(`data/history/${code}.json`, false).catch((e) => { delete hist[code]; throw e; });
  return hist[code];
}

// ================================================================ 圖表共用
const crosshair = {
  id: "crosshair",
  afterDatasetsDraw(c) {
    const a = c.tooltip?.getActiveElements?.();
    if (!a || !a.length) return;
    const x = a[0].element.x, { top, bottom } = c.chartArea, ctx = c.ctx;
    ctx.save(); ctx.strokeStyle = css("--sep"); ctx.lineWidth = 1; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke(); ctx.restore();
  },
};
let chartsReady = false;
function initCharts() {
  if (chartsReady || !window.Chart) return;
  if (window.ChartZoom) Chart.register(window.ChartZoom);
  Chart.register(crosshair);
  chartsReady = true;
}
function themeCharts() {
  if (!window.Chart) return;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = css("--label-3");
  Chart.defaults.borderColor = css("--sep-soft");
}
function rgba(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((x) => x + x).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
// 只看畫面裡那一段的資料來決定 Y 軸範圍
function fitY(c, a, b) {
  const n = c.data.labels.length;
  a = Math.max(0, Math.floor(a ?? c.scales.x.min ?? 0));
  b = Math.min(n - 1, Math.ceil(b ?? c.scales.x.max ?? n - 1));
  let lo = Infinity, hi = -Infinity;
  for (const ds of c.data.datasets) {
    if (ds.hidden) continue;
    for (let i = a; i <= b; i++) { const v = ds.data[i]; if (v != null && isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
  }
  if (!isFinite(lo)) return;
  const log = c.options.scales.y.type === "logarithmic", pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.02 || 1;
  c.options.scales.y.min = log ? lo * 0.92 : lo - pad;
  c.options.scales.y.max = log ? hi * 1.08 : hi + pad;
}
function dateTick(v) {
  const l = this.getLabelForValue(v);
  if (typeof l !== "string" || l.length !== 10) return l;
  return this.max - this.min < 80 ? `${+l.slice(5, 7)}/${+l.slice(8, 10)}` : `${l.slice(0, 4)}/${+l.slice(5, 7)}`;
}
function baseOptions(yFmt, { zoom = false, onChange = null, legend = true } = {}) {
  const o = {
    responsive: true, maintainAspectRatio: false, animation: false, normalized: true,
    interaction: { mode: "index", intersect: false },
    layout: { padding: { top: 4 } },
    plugins: {
      legend: { display: legend, position: "top", align: "start", labels: { color: css("--label-2"), boxWidth: 14, boxHeight: 3, padding: 14, font: { size: 12.5 } } },
      tooltip: {
        backgroundColor: css("--label"), titleColor: css("--card"), bodyColor: css("--card"), cornerRadius: 10, padding: 10,
        titleFont: { weight: "600" }, boxPadding: 4, usePointStyle: true,
        callbacks: { label: (c) => (c.parsed.y == null ? null : ` ${c.dataset.label}：${yFmt(c.parsed.y)}`) },
      },
    },
    scales: {
      x: { ticks: { maxTicksLimit: innerWidth < 600 ? 4 : 7, maxRotation: 0, autoSkip: true, autoSkipPadding: 18, padding: 6, callback: dateTick }, grid: { display: false }, border: { display: false } },
      y: { position: "right", ticks: { callback: yFmt, includeBounds: false, maxTicksLimit: 6, padding: 8 }, grid: { color: css("--sep-soft") }, border: { display: false } },
    },
    elements: { point: { radius: 0, hoverRadius: 4, hitRadius: 6 }, line: { borderWidth: 2, tension: 0, borderJoinStyle: "round" } },
  };
  if (zoom) {
    const done = ({ chart }) => { onChange?.(chart); fitY(chart); chart.update("none"); };
    o.plugins.zoom = {
      pan: { enabled: true, mode: "x", onPanComplete: done },
      zoom: { wheel: { enabled: true, modifierKey: "ctrl" }, pinch: { enabled: true }, mode: "x", onZoomComplete: done },
      limits: { x: { minRange: 10 } },
    };
  }
  return o;
}
function drawChart(id, cfg) {
  initCharts();
  if (!window.Chart) { const el = document.getElementById(id); if (el) el.parentElement.textContent = "圖表元件載入失敗，請重新整理。"; return null; }
  charts[id]?.destroy();
  charts[id] = new Chart(document.getElementById(id), cfg);
  return charts[id];
}
const line = (label, data, color, extra = {}) => ({ label, data, borderColor: color, backgroundColor: color, pointHoverBackgroundColor: color, ...extra });
const areaFill = (color) => (ctx) => {
  const { chart } = ctx, area = chart.chartArea;
  if (!area) return "transparent";
  const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
  g.addColorStop(0, rgba(color, 0.18)); g.addColorStop(1, rgba(color, 0));
  return g;
};

// 時間範圍（分段控制）
const RANGES = [["1月", 1], ["3月", 3], ["1年", 12], ["3年", 36], ["5年", 60], ["10年", 120], ["全部", 0]];
function setupRanges(chartId, dates, initial = "全部", onChange = null) {
  const box = document.querySelector(`.ranges[data-for="${chartId}"]`);
  if (!box || !dates.length) return;
  const first = new Date(dates[0]), last = new Date(dates[dates.length - 1]);
  const months = (last - first) / (30.4 * 864e5);
  const opts = RANGES.filter(([, m]) => m === 0 || m < months * 1.15);
  // 只剩「全部」一個選項時就不顯示（例如資料只有幾天）
  box.innerHTML = opts.length > 1 ? opts.map(([l]) => `<button type="button" data-r="${l}" aria-pressed="false">${l}</button>`).join("") : "";
  const apply = (label) => {
    const m = RANGES.find((r) => r[0] === label)[1], c = charts[chartId];
    if (!c) return;
    let min = 0;
    if (m) {
      const cut = new Date(last); cut.setMonth(cut.getMonth() - m);
      const iso = cut.toISOString().slice(0, 10);
      min = Math.max(0, dates.findIndex((d) => d >= iso));
    }
    const max = dates.length - 1;
    c.options.scales.x.min = min; c.options.scales.x.max = max;
    onChange?.(c, min, max);
    fitY(c, min, max);
    c.update("none");
    box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.r === label)));
  };
  box.onclick = (e) => { const b = e.target.closest("button[data-r]"); if (b) apply(b.dataset.r); };
  apply(opts.some((o) => o[0] === initial) ? initial : "全部");
}

// ================================================================ 載入
async function load() {
  try {
    const [s, m] = await Promise.all([getJSON("data/site.json"), getJSON("data/market.json")]);
    const stamp = s.built + "|" + m.fetched;
    if (stamp === lastStamp) return;      // 沒有新資料就不重畫（保留你縮放的位置）
    lastStamp = stamp; S = s; M = m;
    Q = Object.fromEntries(M.quotes.map((q) => [q.code, q]));
    SECTOR_OF = {};
    for (const [sec, codes] of Object.entries(S.sectors || {})) for (const c of codes) SECTOR_OF[c] = sec;
    dirty = new Set([...PAGES, ...SUBS.map((x) => "learn/" + x)]);
    renderChrome();
    renderRoute();
  } catch (e) {
    const st = $("#marketStatus");
    st.className = "status"; st.innerHTML = `<span class="dot" aria-hidden="true"></span><span>資料讀取失敗：${esc(e.message)}</span>`;
  }
}

// ================================================================ 路由（網址 #market、#learn/dca…）
function parseHash() {
  const h = decodeURIComponent(location.hash.replace(/^#/, ""));
  let [page, sub] = h.split("/");
  if (!PAGES.includes(page)) page = "overview";
  if (page === "learn" && !SUBS.includes(sub)) sub = store.get("learnSub", "dca");
  return { page, sub: SUBS.includes(sub) ? sub : route.sub, player: page === "me" && sub ? sub : null };
}
function legacyHash() {
  // 舊版用 localStorage 的 tab 記住分頁；第一次進來時轉成新的網址
  if (location.hash) return;
  const old = store.get("tab", null);
  const map = { market: "market", ai: "ai", me: "me", lab: "learn/lab", quiz: "learn/quiz", learn: "learn/guide" };
  if (old && map[old]) history.replaceState(null, "", "#" + map[old]);
  store.set("tab", null);
}
function go() {
  const prev = route.page;
  route = parseHash();
  if (route.page === "learn") store.set("learnSub", route.sub);
  if (route.page === "me" && route.player && /^[a-z0-9_]{1,20}$/.test(route.player)) store.set("player", route.player);
  for (const p of PAGES) {
    const el = $("#page-" + p);
    el.hidden = p !== route.page;
    if (p === route.page && prev !== p && !reduced()) { el.classList.remove("entering"); void el.offsetWidth; el.classList.add("entering"); }
  }
  $$("[data-route]").forEach((a) => (a.dataset.route === route.page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  $$("#learnNav a").forEach((a) => (a.dataset.sub === route.sub ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  $$(".sub").forEach((el) => (el.hidden = el.dataset.sub !== route.sub));
  if (prev !== route.page) window.scrollTo(0, 0);
  const titles = { overview: "", market: "市場", ai: "AI", me: (S && S.accounts[curPlayer()]?.label) || "我的帳戶", learn: "學習" };
  document.title = (titles[route.page] ? titles[route.page] + "・" : "") + "百萬模擬存摺";
  renderRoute();
}
function renderRoute() {
  if (!S) return;
  const key = route.page === "learn" ? "learn/" + route.sub : route.page;
  if (route.page === "me" && renderedPlayer !== curPlayer()) dirty.add("me");  // 切換到別本存摺
  if (dirty.has(key)) {
    dirty.delete(key);
    ({ overview: renderOverview, market: renderMarket, ai: renderAI, me: renderMe }[route.page] || (() => renderLearn(route.sub)))();
  } else {
    Object.values(charts).forEach((c) => c.canvas.offsetParent && c.resize());
  }
}

// ================================================================ 頂端與狀態
function marketStatus() {
  const t = tpeNow(), qd = Q.TAIEX?.date, weekday = !["Sat", "Sun"].includes(t.wd);
  if (qd === t.date && t.hm < 13 * 60 + 30) return { live: true, text: "盤中・報價約延遲 20 分鐘" };
  if (qd === t.date) return { live: false, text: `今天已收盤・${md(qd)}` };
  if (weekday && t.hm < 9 * 60) return { live: false, text: "還沒開盤・9:00 開盤" };
  if (weekday && t.hm < 13 * 60 + 30) return { live: false, text: `盤中資料更新中，或今天休市・最後交易日 ${md(qd)}` };
  return { live: false, text: `休市中・最後交易日 ${md(qd)}` };
}
function renderChrome() {
  const t = Q.TAIEX;
  $("#tickVal").textContent = t ? price(t.price) : "—";
  const chg = $("#tickChg");
  chg.textContent = t ? pct(t.pct) : "";
  chg.className = "tick-chg num " + (t ? sign(t.pct) : "");
  const st = marketStatus(), el = $("#marketStatus");
  el.className = "status" + (st.live ? " live" : "");
  el.innerHTML = `<span class="dot" aria-hidden="true"></span><span>${esc(S.status?.error ? "上次更新失敗：" + S.status.error : st.text)}</span>`;
  $("#builtAt").textContent = `報價 ${M.fetched}・帳本結算到 ${S.last_processed}・網站產生於 ${S.built}`;
  $("#linkRepo").href = `https://github.com/${S.repo}`;
  $("#linkRefresh").href = `https://github.com/${S.repo}/actions/workflows/sim.yml`;
  // 下單用的股票建議清單
  const codes = Object.keys(S.names);
  $("#codeList").innerHTML = codes.map((c) => `<option value="${c}">${esc(S.names[c])}</option>`).join("");
}

// ================================================================ 共用：股票列、帳戶、分配條
function rowHTML(code, { side = "", right = null } = {}) {
  const q = Q[code], sec = sectorOf(code);
  const pill = right ?? `<span class="pill ${q ? sign(q.pct) : ""}">${q ? pct(q.pct) : "—"}</span>`;
  return `<button class="row" type="button" data-code="${esc(code)}">
    <span class="row-name"><b>${esc(nameOf(code))}</b><small>${esc(code)}${sec ? "・" + esc(sec) : ""}</small></span>
    ${side ? `<span class="side">${side}</span>` : `<span class="row-price">${q ? price(q.price) : "—"}</span>`}
    ${pill}</button>`;
}
function allocHTML(a, colorVar) {
  const total = a.value || 1;
  const parts = a.positions.map((p) => ({ name: p.name, v: p.value }));
  const shades = [100, 78, 60, 46, 36, 28, 22];
  const segs = parts.map((p, i) => ({ ...p, color: `color-mix(in srgb, var(${colorVar}) ${shades[Math.min(i, shades.length - 1)]}%, var(--card))` }));
  const bar = segs.map((s) => `<i style="width:${(s.v / total) * 100}%;background:${s.color}"></i>`).join("") +
    `<i style="flex:1;background:transparent"></i>`;
  const legendItems = segs.slice(0, 4).map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)} ${((s.v / total) * 100).toFixed(0)}%</span>`);
  if (segs.length > 4) legendItems.push(`<span>其他 ${segs.length - 4} 檔</span>`);
  legendItems.push(`<span><i style="background:var(--fill)"></i>現金 ${((a.cash / total) * 100).toFixed(0)}%</span>`);
  return `<div class="alloc" role="img" aria-label="資產分配：現金 ${((a.cash / total) * 100).toFixed(0)}%">${bar}</div><div class="alloc-legend">${legendItems.join("")}</div>`;
}
function holdingsHTML(a) {
  if (!a.positions.length) return `<p class="card-note">還沒有持股。</p>`;
  return `<div class="list">${a.positions.map((p) => rowHTML(p.code, {
    side: `${money(p.shares)} 股・市值 ${money(p.value)}`,
    right: `<span class="pill ${sign(p.pnl_pct)}" title="損益 ${signed(p.pnl)} 元">${pct(p.pnl_pct)}</span>`,
  })).join("")}</div>`;
}
function pendingHTML(a, cancellable) {
  if (!a.pending.length) return "";
  return `<h3 class="sub-title">等待成交的預約單</h3><div class="table-wrap"><table class="table stack-sm"><thead><tr><th>動作</th><th>股票</th><th class="r">數量</th><th>成交</th><th>理由</th>${cancellable ? "<th></th>" : ""}</tr></thead><tbody>` +
    a.pending.map((o) => `<tr><td class="${o.side === "buy" ? "up" : "down"} nowrap">${SIDE[o.side]}</td><td class="nowrap main">${esc(o.name)} <small>${esc(o.code)}</small></td>
      <td class="r nowrap" data-label="數量">${o.shares ? money(o.shares) + " 股" : o.value === "all" ? "全部現金" : "約 " + money(o.value) + " 元"}</td>
      <td class="nowrap" data-label="成交">${AT[atOf(o)]}</td>
      <td class="note"><small>${esc(o.note)}</small></td>${cancellable ? `<td class="nowrap"><a target="_blank" rel="noopener" href="${issueURL(`取消預約單 ${o.id}`, { action: "cancel", id: o.id }, `取消：${SIDE[o.side]} ${o.name} ${o.shares} 股`)}">取消</a></td>` : ""}</tr>`).join("") +
    `</tbody></table></div><p class="card-note">開盤單用 9:00 開盤價、收盤單用 13:30 收盤價成交；在那個時間之後才下的單，等下一個交易日。</p>`;
}
function tradesHTML(a) {
  if (!a.trades.length) return `<p class="card-note">還沒有交易紀錄。</p>`;
  return `<div class="table-wrap"><table class="table stack-sm"><thead><tr><th>日期</th><th>動作</th><th>股票</th><th class="r">股數</th><th class="r">價格</th><th class="r">手續費＋稅</th><th class="r">實現損益</th></tr></thead><tbody>` +
    a.trades.map((t) => `<tr><td class="nowrap">${md(t.date)}</td><td class="${t.side.startsWith("buy") ? "up" : "down"} nowrap">${SIDE[t.side]}</td>
      <td class="main">${esc(t.name)}${t.note ? `<br><small>${esc(t.note)}</small>` : ""}</td><td class="r" data-label="股數">${money(t.shares)}</td><td class="r nowrap" data-label="價格">${price(t.price)} <small>${AT[atOf(t)]}</small></td>
      <td class="r" data-label="手續費＋稅">${money(t.fee + t.tax)}</td><td class="r ${sign(t.realized_pnl || 0)}" data-label="實現損益">${t.realized_pnl != null ? signed(t.realized_pnl) : "—"}</td></tr>`).join("") +
    `</tbody></table></div>` + (a.income.length ? `<h3 class="sub-title">股利與分割</h3><div class="table-wrap"><table class="table"><tbody>` +
    a.income.map((x) => `<tr><td class="nowrap">${md(x.date)}</td><td>${esc(x.name)}</td><td>${x.type === "dividend" ? `每股 ${x.per_share} 元 × ${money(x.shares)} 股` : `1 股變 ${x.ratio} 股`}</td>
      <td class="r up">${x.type === "dividend" ? "+" + money(x.amount) : ""}</td></tr>`).join("") + `</tbody></table></div>` : "");
}

// ================================================================ 總覽
function renderOverview() {
  const A = S.accounts, keys = acctKeys();
  const hasData = keys.some((k) => A[k].equity.length > 0);
  const leader = hasData ? keys.reduce((a, b) => (A[b].value > A[a].value ? b : a)) : null;
  const box = $("#accounts");
  box.classList.toggle("many", keys.length > 3);
  box.style.setProperty("--n-acct", keys.length);
  box.innerHTML = keys.map((k) => {
    const a = A[k], cv = colorOf(k);
    return `<article class="acct" aria-label="${esc(a.label)}">
      <p class="acct-name"><i class="sw ${k}" style="background:var(${cv})"></i>${esc(a.label)}</p>
      <p class="acct-value">${money(a.value)}</p>
      <p class="acct-row"><span>現金 <span class="num">${money(a.cash)}</span></span><span class="pill sm ${sign(a.pnl)}">${pct(a.pnl_pct)}</span></p>
      ${allocHTML(a, cv)}
      ${a.joined && a.joined > S.start_date ? `<p class="joined">${ymd(a.joined)} 收盤後加入</p>` : ""}
      ${k === leader && a.pnl !== 0 ? `<span class="lead">領先</span>` : ""}
    </article>`;
  }).join("");

  // 存摺餘額走勢
  $("#equityEmpty").hidden = hasData;
  $("#equityChart").parentElement.hidden = !hasData;
  $('.ranges[data-for="equityChart"]').hidden = !hasData;
  if (hasData) {
    // 用日期對齊：比較晚加入的玩家，從加入那天的 100 萬開始畫
    const labels = [S.start_date, ...[...new Set(keys.flatMap((k) => A[k].equity.map((e) => e.date)))].sort()];
    const ser = (k) => {
      const m = new Map(A[k].equity.map((e) => [e.date, e.value]));
      const from = A[k].joined && A[k].joined > S.start_date ? A[k].joined : S.start_date;
      return labels.map((d) => m.get(d) ?? (d === from ? S.config.start_cash : null));
    };
    drawChart("equityChart", { type: "line", data: { labels, datasets: keys.map((k) =>
      line(A[k].label, ser(k), css(colorOf(k)), k === "bench" ? { borderDash: [6, 4] } : {})) },
    options: baseOptions((v) => (v / 10000).toFixed(1) + " 萬", { zoom: true }) });
    setupRanges("equityChart", labels);
  } else {
    const pend = keys.reduce((n, k) => n + A[k].pending.length, 0);
    $("#equityEmptyText").textContent = pend
      ? `已經有 ${pend} 張預約單在排隊，成交那天的 16:17 結算後就會開始畫線。`
      : "預約單成交那天的 16:17 結算後，這裡就會開始畫線。";
  }

  // 接下來
  const d = S.config.days_to_rebalance;
  const items = [];
  for (const [at, when] of [["open", "下個開盤 9:00"], ["close", "下個收盤 13:30"]]) {
    const pendOf = (k) => A[k].pending.filter((o) => atOf(o) === at).length;
    const n = keys.reduce((s, k) => s + pendOf(k), 0);
    if (n) items.push([when, `${n} 張預約單成交`, keys.filter(pendOf).map((k) => `${shortOf(k)}：${pendOf(k)} 張`).join("・") + `，用${AT[at]}價成交`]);
  }
  items.push(["每天 16:17", "自動結算", `成交、配息、更新 ${keys.length} 本存摺。上次結算：${md(S.last_processed)}`]);
  items.push([d === null ? "第一次" : d === 0 ? "下次結算" : `${d} 個交易日後`, "AI 重新選股", `每 ${S.config.rebalance} 個交易日一次`]);
  items.push(["盤中", "每 30 分鐘更新報價", "GitHub 排程有時會晚幾分鐘"]);
  $("#timeline").innerHTML = items.map(([w, t, s]) => `<li><span class="when">${esc(w)}</span><span class="what">${esc(t)}<small>${esc(s)}</small></span></li>`).join("");

  // 今天的台股
  const t = Q.TAIEX;
  $("#todayNum").innerHTML = t ? `<span class="big">${price(t.price)}</span><span class="pill ${sign(t.chg)}">${pct(t.pct)}</span><span class="card-note">${t.chg > 0 ? "+" : t.chg < 0 ? MINUS : ""}${price(Math.abs(t.chg))} 點・${md(t.date)}</span>` : `<span class="card-note">加權指數暫時抓不到</span>`;
  const id = M.intraday || [];
  if (id.length) {
    const up = id[id.length - 1].v >= id[0].v, color = css(up ? "--up" : "--down");
    const o = baseOptions((v) => money(v), { legend: false });
    o.scales.y.display = false; o.scales.x.ticks.maxTicksLimit = 4;
    drawChart("intradayChart", { type: "line", data: { labels: id.map((p) => p.t), datasets: [line("加權指數", id.map((p) => p.v), color, { fill: "start", backgroundColor: areaFill(color), borderWidth: 1.8 })] }, options: o });
  }
  const stocks = M.quotes.filter((q) => q.kind === "stock").sort((a, b) => b.pct - a.pct);
  $("#movers").innerHTML = `<div><h3>漲最多</h3><div class="list">${stocks.slice(0, 3).map((q) => rowHTML(q.code, { side: price(q.price) })).join("")}</div></div>
    <div><h3>跌最多</h3><div class="list">${stocks.slice(-3).reverse().map((q) => rowHTML(q.code, { side: price(q.price) })).join("")}</div></div>`;
}

// ================================================================ 市場
function renderMarket() {
  const st = marketStatus();
  $("#marketSub").textContent = `${st.text}。點任何一檔股票，看它的長期走勢和基本數字。`;
  renderWatchlist();
  // 熱力圖
  const qd = Q.TAIEX?.date;
  $("#heatNote").textContent = st.live ? `盤中・${M.fetched.slice(11)} 更新` : `${md(qd)} 收盤`;
  $("#heatmap").innerHTML = Object.entries(S.sectors).map(([sec, codes]) => `<div class="heat-sector"><h3>${esc(sec)}</h3><div class="heat-grid">${codes.map((c) => {
    const q = Q[c], h = heatColor(q?.pct);
    return `<button class="tile${h.light ? " light" : ""}" type="button" data-code="${c}" style="background:${h.bg}" aria-label="${esc(nameOf(c))} ${q ? pct(q.pct) : "沒有報價"}"><b>${esc(nameOf(c))}</b><span>${q ? pct(q.pct) : "—"}</span></button>`;
  }).join("")}</div></div>`).join("");
  // 加權指數長期走勢
  loadHist("TAIEX").then((h) => drawLongChart("taiexChart", "TAIEX", h, { initial: "5年", statsEl: $("#taiexStats") }))
    .catch(() => ($("#taiexStats").textContent = "長期資料讀取失敗。"));
  renderQuotes();
}
function heatColor(p) {
  if (p == null || Math.abs(p) < 0.0005) return { bg: "var(--fill)", light: false };
  const alpha = 0.16 + 0.84 * Math.min(1, Math.abs(p) / 0.04);
  return { bg: `rgba(var(${p > 0 ? "--heat-up" : "--heat-down"}), ${alpha.toFixed(2)})`, light: alpha > 0.55 };
}
function renderWatchlist() {
  const wl = store.get("watchlist", []);
  $("#watchlist").innerHTML = wl.length ? `<div class="list">${wl.map((c) => rowHTML(c)).join("")}</div>`
    : `<div class="empty-state"><p class="empty-title">還沒有自選股</p><p>打開任何一檔股票，按右上角的星星就會加到這裡。</p><button class="btn btn-secondary" type="button" data-open-search>搜尋股票</button></div>`;
}
function renderQuotes() {
  const mode = store.get("quoteSort", "pct");
  $$("#sortSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.sort === mode)));
  const list = M.quotes.filter((q) => q.kind !== "index");
  const order = Object.keys(S.sectors);
  const rank = (c) => { const s = sectorOf(c), i = order.indexOf(s); return i < 0 ? order.length : i; };
  list.sort(mode === "code" ? (a, b) => a.code.localeCompare(b.code) : mode === "sector" ? (a, b) => rank(a.code) - rank(b.code) || b.pct - a.pct : (a, b) => b.pct - a.pct);
  const SHOW = 12;
  $("#quotes").innerHTML = list.slice(0, SHOW).map((q) => rowHTML(q.code)).join("") +
    (list.length > SHOW ? `<details class="disclosure more-rows"><summary>顯示全部 ${list.length} 檔</summary><div class="list">${list.slice(SHOW).map((q) => rowHTML(q.code)).join("")}</div></details>` : "");
}

// 長期走勢圖（加權指數頁和個股資訊卡共用）
function drawLongChart(id, code, h, { initial = "1年", statsEl = null, cmp = null, markers = true } = {}) {
  const name = nameOf(code);
  const n = h.c.length;
  const main = line(name, h.c.slice(), css("--label"), { borderWidth: 1.8, fill: cmp ? false : "start" });
  const ds = [main];
  let bench = null;
  if (cmp) {  // 和 0050 比：對齊日期，在畫面最左邊的點都換算成 100
    const map = new Map(cmp.d.map((d, i) => [d, cmp.c[i]]));
    let lastV = null;
    const aligned = h.d.map((d) => { const v = map.get(d); if (v != null) lastV = v; return lastV; });
    bench = line("0050", aligned, css("--s-bench"), { borderDash: [6, 4], borderWidth: 1.6 });
    ds.push(bench);
  }
  if (markers && code !== "TAIEX" && !cmp) {
    const idx = new Map(h.d.map((d, i) => [d, i]));
    for (const [k, cv, who] of acctKeys().filter((k) => k !== "bench").map((k) => [k, colorOf(k), shortOf(k)])) {
      for (const side of ["buy", "sell"]) {
        const pts = new Array(n).fill(null);
        let any = false;
        for (const t of S.accounts[k].trades) if (t.code === code && t.side === side && idx.has(t.date)) { pts[idx.get(t.date)] = t.price; any = true; }
        if (any) ds.push({ type: "line", label: `${who}${SIDE[side]}`, data: pts, showLine: false, borderColor: css("--card"), backgroundColor: css(cv),
          pointRadius: 6, pointHoverRadius: 8, pointBorderWidth: 2, pointStyle: side === "buy" ? "triangle" : "rectRot", _marker: true });
      }
    }
  }
  const raw = { main: h.c, bench: bench ? bench.data.slice() : null };
  const recolor = (c, a, b) => {
    a = Math.max(0, Math.floor(a ?? c.scales.x.min)); b = Math.min(n - 1, Math.ceil(b ?? c.scales.x.max));
    if (cmp) {
      const first = (arr) => { for (let i = a; i <= b; i++) if (arr[i] != null) return arr[i]; return null; };
      const b0 = first(raw.main), b1 = first(raw.bench);
      main.data = raw.main.map((v) => (v == null || !b0 ? null : (v / b0) * 100));
      bench.data = raw.bench.map((v) => (v == null || !b1 ? null : (v / b1) * 100));
    }
    const up = raw.main[b] >= raw.main[a], color = css(up ? "--up" : "--down");
    main.borderColor = color; main.pointHoverBackgroundColor = color;
    main.backgroundColor = cmp ? color : areaFill(color);
    if (statsEl) longStats(statsEl, h, a, b, cmp ? { bench: raw.bench } : null);
  };
  const fmt = cmp ? (v) => pct(v / 100 - 1, 0) : (v) => price(v);
  const o = baseOptions(fmt, { zoom: true, onChange: (c) => recolor(c), legend: ds.length > 1 });
  if (cmp) o.plugins.tooltip.callbacks.label = (c) => (c.parsed.y == null ? null : ` ${c.dataset.label}：${pct(c.parsed.y / 100 - 1, 1)}`);
  drawChart(id, { type: "line", data: { labels: h.d, datasets: ds }, options: o });
  setupRanges(id, h.d, initial, (c, a, b) => recolor(c, a, b));
}
function longStats(el, h, a, b, cmp) {
  const yrs = (Date.parse(h.d[b]) - Date.parse(h.d[a])) / (365.25 * 864e5);
  const tot = h.c[b] / h.c[a] - 1;
  let peak = h.c[a], dd = 0;
  for (let i = a; i <= b; i++) { peak = Math.max(peak, h.c[i]); dd = Math.min(dd, h.c[i] / peak - 1); }
  let s = `${ymd(h.d[a])} → ${ymd(h.d[b])}：<span class="${sign(tot)}">${pct(tot, 1)}</span>`;
  if (yrs > 1) s += `，年化 ${pct((1 + tot) ** (1 / yrs) - 1, 1)}`;
  s += `，最大回檔 <span class="down">${pct(dd, 1)}</span>`;
  if (cmp?.bench) {
    let i0 = a; while (i0 <= b && cmp.bench[i0] == null) i0++;
    if (i0 < b && cmp.bench[b] != null) s += `；同期 0050 ${pct(cmp.bench[b] / cmp.bench[i0] - 1, 1)}`;
  }
  el.innerHTML = s + "（不含股利）";
}

// ================================================================ AI
function renderAI() {
  const ai = S.ai, d = S.config.days_to_rebalance;
  $("#aiCadence").textContent = d === null ? "AI 還沒做過第一次選股。" : d === 0 ? "下次結算時就會重新選股。" : `再過 ${d} 個交易日重新選股。`;
  const picks = ai.picks || [];
  const chosen = picks.filter((p) => p.chosen);
  $("#picks").innerHTML = chosen.length ? chosen.map((p) => `<button class="pick" type="button" data-code="${p.code}">
      <span class="rank">第 ${p.rank} 名</span><b>${esc(p.name)}</b><small>${p.code}・${esc(sectorOf(p.code))}</small>
      <span class="score">${p.score.toFixed(1)}</span><small>近 1 月 <span class="${sign(p.r20)}">${pct(p.r20, 1)}</span></small><small>近 3 月 <span class="${sign(p.r60)}">${pct(p.r60, 1)}</span></small></button>`).join("")
    : `<p class="card-note">AI 還沒選過股。</p>`;
  $("#ranking").innerHTML = picks.map((p) => rowHTML(p.code, {
    side: `近 1 月 <span class="${sign(p.r20)}">${pct(p.r20, 1)}</span>`,
    right: `<span class="pill">${p.rank}・${p.score.toFixed(1)}</span>`,
  })).join("");
  const STATE = { done: "完成", running: "進行中", waiting: "等待" };
  $("#pipeline").innerHTML = ai.pipeline.map((p) => `<li class="${p.status}"><div><span class="t">${esc(p.title)}</span><span class="state">${STATE[p.status]}${p.time ? "・" + esc(p.time.slice(5)) : ""}</span>
    <p class="d">${esc(p.desc)}</p>${p.detail ? `<p class="detail">${esc(p.detail)}</p>` : ""}</div></li>`).join("");
  $("#btnForceAI").href = issueURL("AI 重新選股", { action: "ai" });
  const a = S.accounts.ai;
  $("#aiBook").innerHTML = allocHTML(a, "--s-ai") + `<h3 class="sub-title">持股</h3>` + holdingsHTML(a) + pendingHTML(a, false) + `<h3 class="sub-title">交易紀錄</h3>` + tradesHTML(a);
}

// ================================================================ 我的帳戶
const ORDER_HELP = "按下後會打開已經填好的 GitHub 頁面，按綠色的 <strong>Create</strong> 就送出了（要先登入 GitHub）。大約 1–3 分鐘處理完，照你選的時間成交。";
function renderMe() {
  const k = curPlayer(), a = S.accounts[k], pl = playerOf(k);
  if (renderedPlayer && renderedPlayer !== k) $("#orderMsg").textContent = "";
  renderedPlayer = k;
  $("#playerSeg").innerHTML = players().length > 1 ? players().map((p) => `<a href="#me/${esc(p.key)}"${p.key === k ? ' aria-current="page"' : ""}><i class="sw" style="background:var(${colorOf(p.key)})" aria-hidden="true"></i>${esc(p.label)}</a>`).join("") : "";
  $("#h-me").textContent = a.label;
  $("#meSub").textContent = `總值 ${money(a.value)} 元・現金 ${money(a.cash)} 元・持股 ${a.positions.length} 檔・${pct(a.pnl_pct)}`;
  $("#orderHelp").innerHTML = pl?.github
    ? `按下後會打開已經填好的 GitHub 頁面。用 GitHub 帳號 <strong>${esc(pl.github)}</strong> 登入，按綠色的 <strong>Create</strong> 就送出了（repo 擁有者也可以代送）。大約 1–3 分鐘處理完，照你選的時間成交。`
    : ORDER_HELP;
  $("#meAlloc").innerHTML = allocHTML(a, colorOf(k));
  $("#meHoldings").innerHTML = holdingsHTML(a);
  $("#mePending").innerHTML = pendingHTML(a, true);
  $("#meTrades").innerHTML = tradesHTML(a);
  renderJournal();
  estimate();
}
async function renderJournal() {
  const k = curPlayer();
  const trades = S.accounts[k].trades.filter((t) => t.side === "buy" || t.side === "sell");
  const box = $("#journal");
  if (!trades.length) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">還沒有交易</p><p>下單時寫下理由。成交之後，這裡會幫你追蹤：當初的判斷，有沒有贏過「買 0050 放著」。</p><button class="btn btn-secondary" type="button" data-focus-order>填第一張預約單</button></div>`;
    return;
  }
  const codes = [...new Set([...trades.map((t) => t.code), "0050"])];
  const H = {};
  await Promise.all(codes.map((c) => loadHist(c).then((h) => (H[c] = h)).catch(() => {})));
  if (k !== curPlayer()) return;  // 讀資料時已經切到別本存摺
  const closeAt = (c, d) => { const h = H[c]; if (!h) return null; let v = null; for (let i = 0; i < h.d.length && h.d[i] <= d; i++) v = h.c[i]; return v; };
  const b0Now = Q["0050"]?.price;
  box.innerHTML = `<div class="table-wrap"><table class="table stack-sm"><thead><tr><th>日期</th><th>動作</th><th>股票與理由</th><th class="r">之後漲跌</th><th class="r">同期 0050</th><th>結果</th></tr></thead><tbody>` +
    trades.map((t) => {
      const now = Q[t.code]?.price, base = closeAt(t.code, t.date) ?? t.price;
      const r = now ? now / base - 1 : null;
      const b = closeAt("0050", t.date), br = b && b0Now ? b0Now / b - 1 : null;
      let verdict = "—";
      if (r != null && t.side === "buy") verdict = br == null ? "" : Math.abs(r - br) < 0.002 ? "和大盤差不多" : r > br ? "贏過大盤" : "輸給大盤";
      else if (r != null) verdict = r < 0 ? "賣得好：之後跌了" : "賣早了：之後又漲";
      return `<tr><td class="nowrap">${md(t.date)}</td><td class="${t.side === "buy" ? "up" : "down"} nowrap">${SIDE[t.side]}</td>
        <td class="main">${esc(t.name)}${t.note ? `<br><small>${esc(t.note)}</small>` : ""}</td><td class="r ${sign(r)}" data-label="之後漲跌">${pct(r, 1)}</td><td class="r ${sign(br)}" data-label="同期 0050">${pct(br, 1)}</td><td class="nowrap verdict-cell">${esc(verdict)}</td></tr>`;
    }).join("") + `</tbody></table></div><p class="card-note">個股和 0050 都從成交那天的收盤價算到最新報價，基準一樣才公平；不含股利與手續費。</p>`;
}

// 下單
function feeOf(amount) { return Math.max(S.config.min_fee, Math.floor(amount * S.config.commission * S.config.discount)); }
function resolveCode(input) {
  const s = String(input || "").trim().toUpperCase().replace(/\.TWO?$/, "");
  if (!s) return null;
  if (/^\d{4,6}[A-Z]?$/.test(s)) return s;
  const raw = String(input).trim();
  const hit = Object.entries(S.names).filter(([, n]) => n === raw);
  if (hit.length === 1) return hit[0][0];
  const part = Object.entries(S.names).filter(([, n]) => n.includes(raw));
  return part.length === 1 ? part[0][0] : null;
}
function readOrder() {
  const f = $("#orderForm");
  return { side: f.side.value, at: f.at.value === "close" ? "close" : "open", code: resolveCode(f.code.value), raw: f.code.value.trim(), shares: Math.floor(+f.shares.value), note: f.note.value.trim().slice(0, 300) };
}
// 現在送出的話，哪一天成交：截止時間（開盤 9:00、收盤 13:30）之前送出用當天的價格，之後等下一個交易日。
// 網站不知道國定假日，遇到休市會順延；實際以 GitHub 收到單的時間為準。
function fillWhen(at) {
  const t = tpeNow(), cutoff = at === "close" ? 13 * 60 + 30 : 9 * 60;
  const lab = at === "close" ? "13:30 收盤價" : "9:00 開盤價";
  if (!["Sat", "Sun"].includes(t.wd) && t.hm < cutoff) return `現在送出：今天 ${lab}成交（今天休市就順延）。`;
  const d = new Date(t.date + "T00:00:00Z");
  do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return `現在送出：${md(d.toISOString().slice(0, 10))}（週${"日一二三四五六"[d.getUTCDay()]}）${lab}成交，遇到休市順延。`;
}
function estimate() {
  const o = readOrder(), box = $("#estimate");
  $("#orderError").textContent = "";
  $("#atHint").textContent = fillWhen(o.at);
  if (!o.code || !(o.shares > 0)) { box.innerHTML = ""; return; }
  const q = Q[o.code], name = nameOf(o.code);
  if (!q) { box.innerHTML = `${esc(name)}：沒有最新報價，成交時用${AT[o.at]}價計算。`; return; }
  const amt = o.shares * q.price, fee = feeOf(amt);
  const tax = o.side === "sell" ? Math.floor(amt * (o.code.startsWith("00") ? S.config.tax_etf : S.config.tax_stock)) : 0;
  const me = S.accounts[curPlayer()], held = me.positions.find((p) => p.code === o.code)?.shares || 0;
  box.innerHTML = `<b>${esc(name)}</b> 最近價 <b>${price(q.price)}</b> 元，${money(o.shares)} 股約 <b>${money(amt)}</b> 元。<br>` +
    (o.side === "sell" ? `手續費 ${fee} 元、證交稅 ${tax} 元，實拿約 <b>${money(amt - fee - tax)}</b> 元。` : `手續費 ${fee} 元，總共約 <b>${money(amt + fee)}</b> 元。`) +
    (o.side === "buy" && amt + fee > me.cash ? `<br><span class="up">現金只有 ${money(me.cash)} 元，不夠。</span>` : "") +
    (o.side === "sell" && held < o.shares ? `<br><span class="up">你只有 ${money(held)} 股可以賣。</span>` : "");
}
function submitOrder(ev) {
  ev.preventDefault();
  const o = readOrder(), err = $("#orderError");
  const fail = (msg, field) => { err.textContent = msg; $("#orderForm")[field]?.focus(); };
  if (!o.code) return fail(o.raw ? `找不到「${o.raw}」，請輸入股票代號（例如 2330）。` : "請輸入股票代號或名稱。", "code");
  if (!(o.shares > 0)) return fail("請輸入股數（至少 1 股）。", "shares");
  const k = curPlayer(), me = S.accounts[k], q = Q[o.code];
  if (o.side === "sell" && (me.positions.find((p) => p.code === o.code)?.shares || 0) < o.shares) return fail("持股不夠，不能賣這麼多。", "shares");
  if (o.side === "buy" && q && o.shares * q.price + feeOf(o.shares * q.price) > me.cash) return fail(`現金只有 ${money(me.cash)} 元，不夠買這麼多。`, "shares");
  err.textContent = "";
  const name = nameOf(o.code);
  const who = k === "me" ? "" : shortOf(k) + "：";
  const url = issueURL(`${who}${SIDE[o.side]} ${name} ${o.shares} 股（${AT[o.at]}）`, { action: o.side, account: k, at: o.at, code: o.code, shares: o.shares, note: o.note },
    `${who}${SIDE[o.side]} ${name}（${o.code}）${o.shares} 股，${AT[o.at]}成交`);
  window.open(url, "_blank", "noopener");
  const track = `https://github.com/${S.repo}/issues?q=${encodeURIComponent("is:issue [模擬]")}`;
  $("#orderMsg").innerHTML = `已打開 GitHub。按 <b>Create</b> 送出後，大約 1–3 分鐘處理完，這裡會出現在「等待成交的預約單」。<a href="${track}" target="_blank" rel="noopener">查看處理進度 ›</a>`;
}
function prefillOrder(side, code) {
  location.hash = "#me/" + curPlayer();
  requestAnimationFrame(() => {
    const f = $("#orderForm");
    f.side.value = side; f.code.value = code; f.shares.value = "";
    estimate();
    f.shares.focus();
  });
}

// ================================================================ 學習
function renderLearn(sub) {
  ({ dca: renderDCA, lab: initLab, quiz: () => (!quizQ ? newQuiz() : (drawQuiz(!!quizQ.answered), renderClues(), renderQuizScore())), glossary: renderGloss, guide: () => {} }[sub] || (() => {}))();
}

// ---- 定期定額
async function renderDCA() {
  if (!DCA) {
    $("#dcaKpis").innerHTML = `<p class="card-note">讀取歷史資料…</p>`;
    try { DCA = await getJSON("data/dca.json", false); } catch (e) { $("#dcaKpis").innerHTML = `<p class="card-note">資料讀取失敗：${esc(e.message)}</p>`; return; }
    const fundSel = $("#dcaFund");
    fundSel.innerHTML = Object.entries(DCA.funds).map(([c, f]) => `<option value="${c}">${c} ${esc(f.name)}</option>`).join("");
    fundSel.value = store.get("dcaFund", "0050") in DCA.funds ? store.get("dcaFund", "0050") : "0050";
    fillDcaYears();
  }
  calcDCA();
  calcFuture();
}
function fillDcaYears() {
  const f = DCA.funds[$("#dcaFund").value];
  const y0 = +f.d[0].slice(0, 4), y1 = +f.last_d.slice(0, 4);
  const sel = $("#dcaStart"), keep = +sel.value;
  sel.innerHTML = Array.from({ length: y1 - y0 + 1 }, (_, i) => y0 + i).map((y) => `<option value="${y}">${y}${y === y0 ? "（最早）" : ""}</option>`).join("");
  sel.value = keep >= y0 && keep <= y1 ? keep : Math.max(y0, y1 - 10);
}
function dcaCalc(f, amount, startYear) {
  let shares = 0, invested = 0, worst = { r: 0, d: null };
  const pts = [], flows = [];
  for (let i = 0; i < f.d.length; i++) {
    if (+f.d[i].slice(0, 4) < startYear) continue;
    const p = f.p[i];
    const fee = Math.max(DCA.fee.min, Math.floor(amount * DCA.fee.rate * DCA.fee.discount));
    shares += (amount - fee) / p;
    invested += amount;
    flows.push({ t: f.d[i], v: -amount });
    const value = shares * p;
    pts.push({ d: f.d[i], invested, value });
    if (value / invested - 1 < worst.r) worst = { r: value / invested - 1, d: f.d[i] };
  }
  const value = shares * f.last_p;
  if (pts.length && pts[pts.length - 1].d !== f.last_d) pts.push({ d: f.last_d, invested, value });
  flows.push({ t: f.last_d, v: value });
  return { invested, value, shares, pts, worst, irr: xirr(flows), months: flows.length - 1 };
}
function xirr(flows) {
  if (flows.length < 2) return null;
  const t0 = Date.parse(flows[0].t);
  const yrs = flows.map((f) => (Date.parse(f.t) - t0) / (365.25 * 864e5));
  const npv = (r) => flows.reduce((s, f, i) => s + f.v / Math.pow(1 + r, yrs[i]), 0);
  const dnpv = (r) => flows.reduce((s, f, i) => s - (yrs[i] * f.v) / Math.pow(1 + r, yrs[i] + 1), 0);
  let r = 0.08;
  for (let k = 0; k < 60; k++) {
    const v = npv(r), dv = dnpv(r);
    if (!isFinite(v) || !isFinite(dv) || dv === 0) break;
    const nr = r - v / dv;
    if (!isFinite(nr) || nr <= -0.99) break;
    if (Math.abs(nr - r) < 1e-9) return Math.abs(npv(nr)) < 1e-3 * Math.abs(flows[0].v) ? nr : null;
    r = nr;
  }
  let lo = -0.99, hi = 2, flo = npv(lo);   // 牛頓法失敗就用二分法
  if (flo * npv(hi) > 0) return null;
  for (let k = 0; k < 300 && hi - lo > 1e-9; k++) { const mid = (lo + hi) / 2, fm = npv(mid); if (flo * fm <= 0) hi = mid; else { lo = mid; flo = fm; } }
  return (lo + hi) / 2;
}
function calcDCA() {
  if (!DCA) return;
  const code = $("#dcaFund").value, f = DCA.funds[code];
  const amount = Math.max(100, Math.floor(+$("#dcaForm").amount.value || 0));
  const start = +$("#dcaStart").value;
  store.set("dcaFund", code);
  const r = dcaCalc(f, amount, start);
  const gain = r.value - r.invested;
  $("#dcaKpis").innerHTML = `
    <div class="kpi"><span>投入本金</span><b>${money(r.invested)}</b><small>${r.months} 個月 × ${money(amount)} 元</small></div>
    <div class="kpi"><span>現在市值</span><b>${money(r.value)}</b><small>${ymd(f.last_d)} 收盤</small></div>
    <div class="kpi"><span>賺了</span><b class="${sign(gain)}">${signed(gain)}</b><small>總報酬 ${pct(r.value / r.invested - 1, 1)}</small></div>
    <div class="kpi"><span>年化報酬</span><b>${r.irr == null ? "—" : pct(r.irr, 1)}</b><small>${r.months < 24 ? "期間不到 2 年，年化數字會被放大" : r.worst.r < -0.005 ? `最慘時帳面 ${pct(r.worst.r, 1)}（${r.worst.d.slice(0, 7).replace("-", "/")}）` : "過程中幾乎沒有虧損過"}</small></div>`;
  const labels = r.pts.map((p) => p.d.slice(0, 7));
  const blue = css("--s-ai");
  const o = baseOptions((v) => (v === 0 ? "0" : v >= 1e6 ? (v / 1e6).toFixed(1) + " 百萬" : (v / 1e4).toFixed(v < 1e5 ? 1 : 0) + " 萬"));
  drawChart("dcaChart", { type: "line", data: { labels, datasets: [
    line("市值", r.pts.map((p) => Math.round(p.value)), blue, { fill: "start", backgroundColor: areaFill(blue) }),
    line("投入本金", r.pts.map((p) => p.invested), css("--s-bench"), { borderDash: [6, 4], borderWidth: 1.6, stepped: true }),
  ] }, options: o });
  $("#dcaNote").textContent = `用 ${f.name} 每個月第一個交易日的「還原權值」價格計算，等於股利自動再投入。手續費假設 0.1425% 打 ${DCA.fee.discount * 10} 折、每筆最低 ${DCA.fee.min} 元；零股用小數股數近似。過去的報酬不代表未來。資料更新於 ${DCA.generated}。`;
}
function calcFuture() {
  const f = $("#futForm");
  const A = Math.max(100, Math.floor(+f.amount.value || 0)), years = +f.years.value, n = years * 12;
  $("#futYearsOut").textContent = years;
  const fv = (r) => { const i = Math.pow(1 + r, 1 / 12) - 1; return A * ((Math.pow(1 + i, n) - 1) / i); };
  const base = A * n;
  $("#futKpis").innerHTML = [["保守", 0.03], ["中等", 0.06], ["樂觀", 0.08]].map(([t, r]) => {
    const v = fv(r);
    return `<div class="kpi"><span>${t}（年 ${r * 100}%）</span><b>${money(v)}</b><small>本金 ${money(base)}，多出 ${money(v - base)}</small></div>`;
  }).join("");
}

// ---- 回測實驗室（事先算好）
async function initLab() {
  if (!LAB) {
    $("#labMsg").textContent = "讀取回測資料…";
    try { LAB = await getJSON("data/lab.json", false); } catch (e) { $("#labMsg").textContent = "回測資料讀取失敗：" + e.message; return; }
  }
  $("#labMsg").textContent = `回測資料計算於 ${LAB.generated}，每月更新一次。已扣手續費與證交稅。`;
  showLab();
}
function showLab() {
  if (!LAB) return;
  const f = $("#labForm"), ex = f.ex.checked ? 1 : 0;
  const r = LAB.runs[`${f.sy.value}-${f.top.value}-${f.reb.value}-${ex}`], b = LAB.base[`${f.sy.value}-${ex}`];
  if (!r || !b) return;
  $("#labResult").hidden = false;
  const o = baseOptions((v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + " 百萬" : (v / 1e4).toFixed(0) + " 萬"), { zoom: true });
  o.scales.y.type = "logarithmic";
  const yLab = o.scales.y.ticks.callback;
  o.scales.y.ticks.callback = (v) => { const m = v / 10 ** Math.floor(Math.log10(v)); return [1, 2, 5].some((x) => Math.abs(m - x) < 1e-6) ? yLab(v) : ""; };
  drawChart("labChart", { type: "line", data: { labels: b.dates, datasets: [
    line(`AI 選股（前 ${f.top.value} 名）`, r.ai, css("--s-ai")),
    line(`買 ${S.config.benchmark} 放著`, b.bench, css("--s-bench"), { borderDash: [6, 4] }),
    line("股票池平均買（參考）", b.ew, css("--s-bench"), { borderWidth: 1, borderDash: [1, 3] }),
  ] }, options: o });
  setupRanges("labChart", b.dates);
  const rows = Object.keys(r.stats);
  const cols = [[r.stats, "AI 選股"], [b.stats_bench, "買 0050"], [b.stats_ew, "股票池平均"]];
  $("#labStats").innerHTML = `<caption>100 萬的結果</caption><thead><tr><th></th>${cols.map((c) => `<th class="r">${c[1]}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((k) => `<tr><td>${k}</td>${cols.map((c) => `<td class="r">${c[0][k].replace(/^-/, MINUS)}</td>`).join("")}</tr>`).join("") + "</tbody>";
  $("#labYearly").innerHTML = `<caption>每年報酬</caption><thead><tr><th>年</th><th class="r">AI</th><th class="r">0050</th><th class="r">誰贏</th></tr></thead><tbody>` +
    b.years.map((y, i) => `<tr><td>${y}</td><td class="r ${sign(r.yearly[i])}">${pct(r.yearly[i], 1)}</td><td class="r ${sign(b.yearly_bench[i])}">${pct(b.yearly_bench[i], 1)}</td><td class="r">${r.yearly[i] > b.yearly_bench[i] ? "AI" : "0050"}</td></tr>`).join("") + "</tbody>";
  const lose = b.years.filter((_, i) => r.yearly[i] < b.yearly_bench[i]).length;
  $("#labLesson").innerHTML = `<p>這段期間 AI 總共付了 <strong>${money(r.fees)} 元</strong>手續費和稅，${b.years.length} 年裡有 <strong>${lose} 年</strong>輸給 0050。</p>` +
    (ex ? `<p>你拿掉了後來才大漲的股票（${LAB.later_winners.map(esc).join("、")}），AI 也只用剩下的股票重新訓練。成績變差多少，就是「用今天的名單回測」被<strong>倖存者偏差</strong>灌水的部分。</p>`
      : `<p>注意：股票池是用<strong>今天</strong>的大型股名單，裡面有後來才大漲的公司（例如世芯、奇鋐、緯穎），當年的 AI 不可能知道。打開上面的開關比較看看。</p>`) +
    `<p>一直換設定、只留成績最好的那組，大多只是挑到運氣好的組合（<strong>過度擬合</strong>），用在未來通常會變差。真正的考驗是首頁那幾本存摺。</p>`;
}

// ---- 猜漲跌
let quizQ = null;
async function newQuiz() {
  if (!QUIZ) {
    $("#quizClues").innerHTML = `<p class="card-note">讀取題庫…</p>`;
    try { QUIZ = await getJSON("data/quiz.json", false); } catch (e) { $("#quizClues").innerHTML = `<p class="card-note">題庫讀取失敗：${esc(e.message)}</p>`; return; }
  }
  const seen = new Set(store.get("quizSeen", []));
  let pool = QUIZ.questions.map((_, i) => i).filter((i) => !seen.has(i));
  if (!pool.length) { store.set("quizSeen", []); pool = QUIZ.questions.map((_, i) => i); }
  const i = pool[Math.floor(Math.random() * pool.length)];
  quizQ = { ...QUIZ.questions[i], idx: i, answered: false };
  $("#quizReveal").hidden = true; $("#btnNextQuiz").hidden = true; $("#quizActions").hidden = false;
  drawQuiz(false); renderClues(); renderQuizScore();
}
function drawQuiz(reveal) {
  const q = quizQ, n = q.hist.length, f = reveal ? q.fut.length - 1 : 0;
  const labels = [...q.hist.map((_, i) => i - n + 1), ...Array.from({ length: f }, (_, i) => i + 1)];
  const pad = (arr) => [...arr, ...Array(f).fill(null)];
  const o = baseOptions((v) => v.toFixed(0));
  o.scales.x.ticks.callback = function (v) { const l = this.getLabelForValue(v); return l == 0 ? "出題日" : l + " 天"; };
  o.plugins.tooltip.callbacks.label = (c) => (c.parsed.y == null ? null : ` ${c.dataset.label}：${c.parsed.y.toFixed(1)}`);
  const ds = [
    line("股價（出題日 = 100）", pad(q.hist), css("--label")),
    line("月線", pad(q.ma20), css("--s-ai"), { borderWidth: 1.3 }),
    line("季線", pad(q.ma60), css("--s-me"), { borderWidth: 1.3 }),
    line("0050", pad(q.bench), css("--s-bench"), { borderWidth: 1.3, borderDash: [5, 4] }),
  ];
  if (reveal) {
    const end = q.fut[q.fut.length - 1], color = css(end >= 100 ? "--up" : "--down");
    ds.push(line("之後 20 天", [...Array(n - 1).fill(null), ...q.fut], color, { borderWidth: 2.4 }));
    ds.push(line("0050 之後", [...Array(n - 1).fill(null), ...q.fut_bench], css("--s-bench"), { borderWidth: 1.3, borderDash: [5, 4] }));
  }
  drawChart("quizChart", { type: "line", data: { labels, datasets: ds }, options: o });
}
function clueList() {
  const c = quizQ.clues, item = (good, text, why) => ({ good, text, why });
  return [
    item(c.r20 > 0, `近 1 個月 <span class="${sign(c.r20)}">${pct(c.r20, 1)}</span>`, "短期動能"),
    item(c.r60 > 0, `近 3 個月 <span class="${sign(c.r60)}">${pct(c.r60, 1)}</span>`, "過去漲的股票，接下來稍微比較容易繼續漲（動能效應），但很常失靈"),
    item(c.above20, c.above20 ? "股價在月線上面" : "股價跌破月線", "在最近 20 天平均價之上 = 短線買的人大多賺錢"),
    item(c.above60, c.above60 ? "股價在季線上面" : "股價跌破季線", "季線常被當作中期趨勢的分界"),
    item(c.from_high > -0.1, `離半年最高點 ${pct(c.from_high, 1)}`, "很接近高點代表趨勢強；離很遠代表曾經大跌"),
    item(null, `波動度（年化）${pct(c.vol, 0)}`, "數字越大，一個月內震盪越大，猜錯的代價也越大"),
    item(c.mkt_above60, `大盤近 3 個月 <span class="${sign(c.mkt_r60)}">${pct(c.mkt_r60, 1)}</span>，${c.mkt_above60 ? "在季線上" : "在季線下"}`, "大部分股票會跟著大盤走，大盤是最大的影響因素"),
  ];
}
function renderClues() {
  const b = quizQ.base;
  $("#quizClues").innerHTML = `<ul class="clues">${clueList().map((x) => `<li><span class="cdot ${x.good === null ? "" : x.good ? "u" : "d"}" aria-hidden="true"></span>
    <span>${x.text}<small>${x.why}</small></span></li>`).join("")}</ul>` +
    (b.p_up != null ? `<div class="base"><strong>歷史經驗</strong>：出題日以前，跟這次「季線、近 3 月漲跌、大盤位置」一樣的情況出現過 ${money(b.n)} 次，20 天後上漲的有 <strong>${(b.p_up * 100).toFixed(0)}%</strong>，平均 <span class="${sign(b.mean)}">${pct(b.mean, 1)}</span>。就算最好的情況通常也只有 6–7 成，所以不能只靠線型。</div>` : "");
}
function answer(choice) {
  const q = quizQ;
  if (!q || q.answered) return;
  q.answered = true;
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
  const list = clueList().filter((x) => x.good !== null), bull = list.filter((x) => x.good).length;
  const share = Math.abs(q.market_part) / (Math.abs(q.market_part) + Math.abs(q.own_part) || 1);
  const el = $("#quizReveal");
  el.hidden = false;
  el.innerHTML = `
    <p class="verdict"><b>${correct ? "✓ 猜對了。" : "✗ 猜錯了。"}</b>這是 <strong>${esc(q.name)}（${q.code}）</strong>，出題日 ${q.date}。
      接下來 20 個交易日 <span class="${sign(q.ret)}">${pct(q.ret, 1)}</span>，同期 0050 <span class="${sign(q.bench_ret)}">${pct(q.bench_ret, 1)}</span>。</p>
    <h3>為什麼會這樣走？</h3>
    <div class="kpis kpis-3">
      <div class="kpi"><span>大盤帶動（估計）</span><b class="${sign(q.market_part)}">${pct(q.market_part, 1)}</b></div>
      <div class="kpi"><span>公司自己的部分</span><b class="${sign(q.own_part)}">${pct(q.own_part, 1)}</b></div>
      <div class="kpi"><span>合計</span><b class="${sign(q.ret)}">${pct(q.ret, 1)}</b></div>
    </div>
    <p class="card-note">過去半年的 <strong>beta 是 ${q.beta}</strong>：大盤漲 1%，它平均跟著動 ${q.beta}%。${share > 0.6 ? "這次<strong>主要是大盤帶動</strong>，猜對大盤方向就猜對大半。" : share < 0.35 ? "這次<strong>主要是公司自己的因素</strong>（財報、營收、產業消息…），光看線型很難猜到。" : "這次大盤和公司自己的因素都有影響。"}</p>
    <h3>線索準不準？</h3>
    <p class="card-note">${list.length} 個方向性線索裡 ${bull} 個偏多、${list.length - bull} 個偏空；結果${up ? "上漲" : "下跌"}，${(bull > list.length / 2) === up && bull !== list.length / 2 ? "線索這次是對的" : "線索這次沒說中"}。${q.base.p_up != null ? `歷史經驗是 ${(q.base.p_up * 100).toFixed(0)}% 會漲。` : ""}</p>
    <p class="card-note"><strong>AI 當時的看法</strong>：在 ${q.ai.n} 檔裡排第 ${q.ai.rank} 名，${q.ai.buy ? "認為它會贏過其他股票" : "認為它會輸給其他股票"}；結果它${beat ? "贏過" : "輸給"} 0050，${aiCorrect ? "AI 對了" : "AI 錯了"}。AI 猜的是「贏不贏大盤」，只用出題日以前的資料訓練。</p>
    <h3>變化最大的 3 天</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>日期</th><th class="r">${esc(q.name)}</th><th class="r">0050</th><th></th></tr></thead><tbody>
      ${q.big_days.map((d) => `<tr><td class="nowrap">${d.date}</td><td class="r ${sign(d.r)}">${pct(d.r, 1)}</td><td class="r ${sign(d.m)}">${pct(d.m, 1)}</td>
        <td><small>${Math.abs(d.r - d.m) > 0.025 ? "跟大盤不同步，可能有公司消息" : "跟著大盤動"}・<a href="${news(d.date)}" target="_blank" rel="noopener">查那幾天的新聞</a></small></td></tr>`).join("")}
    </tbody></table></div>
    <p class="card-note">「大盤帶動」是用過去半年的關係估計的，不是精確答案。真正的原因要看新聞和公司公告。</p>`;
  $("#btnNextQuiz").hidden = false;
}
function renderQuizScore() {
  const z = store.get("quizScore", { played: 0, me: 0, ai: 0, up: 0, my_ret: 0, all_ret: 0 });
  const r = (n) => (z.played ? ((n / z.played) * 100).toFixed(0) + "%" : "—");
  $("#quizScore").innerHTML = `<div class="score-grid">
    <div>玩了幾題<b>${z.played}</b></div><div>你的答對率<b>${r(z.me)}</b></div>
    <div>AI 猜「贏不贏大盤」<b>${r(z.ai)}</b></div><div>一直猜會漲<b>${r(z.up || 0)}</b></div>
    <div>你的累積報酬<b class="${sign(z.my_ret)}">${pct(z.my_ret, 1)}</b></div><div>每題都買<b class="${sign(z.all_ret)}">${pct(z.all_ret, 1)}</b></div></div>
    <p class="card-note">玩 30 題以上再比。如果你和 AI 都在 50% 附近，代表短期漲跌真的很難猜；如果「每題都買」比你高，代表挑時機反而讓你少賺。</p>`;
}

// ---- 名詞
const GLOSS = [
  ["股票", "公司的一小部分所有權。公司賺錢，股東可能分到股利；公司被看好，股價就可能上漲。"],
  ["ETF", "一次買一籃股票的基金，在股市裡像股票一樣買賣。買一檔就等於分散到很多公司。"],
  ["0050／006208", "都追蹤台灣市值最大的 50 家公司，等於買台灣大盤。006208 的管理費比較低。"],
  ["高股息 ETF", "像 0056、00878，挑配息比較高的股票。配息多，但長期總報酬不一定比較好。"],
  ["張與零股", "1 張 = 1,000 股。台積電一張要兩百多萬，所以小資族會買零股（1 股起）。"],
  ["手續費", "買和賣都收 0.1425%，網路下單通常打折，每筆有最低收費（常見 20 元，零股或定期定額常是 1 元）。"],
  ["證交稅", "只有賣出時收：股票 0.3%、ETF 0.1%。買賣越頻繁，被扣越多。"],
  ["定期定額", "每個月固定日期買固定金額，不用猜時機。跌的時候同樣的錢會買到比較多股。"],
  ["股利", "公司把賺到的錢分給股東，台灣常見的是現金股利。"],
  ["除息、填息", "發股利那天，股價會先扣掉股利金額（除息）；之後股價漲回除息前的價格，叫做填息。"],
  ["殖利率", "一年的股利 ÷ 股價。殖利率高不一定好，有可能是股價跌很多造成的。"],
  ["本益比（P/E）", "股價 ÷ 每股盈餘，可以想成「用現在的價格買，大約幾年能賺回來」。要跟同產業比才有意義。"],
  ["EPS", "每股盈餘：公司一年賺的錢 ÷ 股數，數字越高代表每一股幫你賺越多。"],
  ["營收", "公司賣東西收到的錢。台灣上市公司每月 10 號前會公布上個月的營收。"],
  ["毛利率", "（營收 − 成本）÷ 營收，代表產品本身賺不賺錢，越高通常代表越有競爭力。"],
  ["市值", "股價 × 總股數，代表市場覺得這家公司值多少錢。"],
  ["加權指數（大盤）", "台灣上市股票整體表現的指標，市值越大的公司影響越大，台積電佔很大比重。"],
  ["漲跌幅限制", "台股一天最多漲或跌 10%。"],
  ["月線、季線", "過去 20 個、60 個交易日的平均價格。股價在線上面，代表最近的趨勢偏強，但不保證會繼續。"],
  ["年化報酬", "把多年的總報酬換算成「平均每年」多少，方便比較不同長度的投資。"],
  ["最大回檔", "從最高點跌到最低點的幅度。−30% 代表 100 萬曾經變成 70 萬，先想想自己受不受得了。"],
  ["波動度", "價格上下震盪的程度。波動越大，短期賺賠都越劇烈。"],
  ["beta", "大盤漲跌 1% 時，這檔股票平均跟著動多少。大於 1 代表比大盤更激烈。"],
  ["分散投資", "不把錢放在同一個地方，降低單一公司出事的傷害。ETF 本身就是一種分散。"],
  ["再平衡", "定期把資產比例調回原本的設定，例如股票漲太多就賣一點、補回現金。"],
  ["回測", "用歷史資料模擬一個策略「如果過去這樣做」的結果。只能參考，不代表未來。"],
  ["倖存者偏差", "只看到活下來的贏家、忘了被淘汰的輸家，讓過去看起來比實際好。"],
  ["過度擬合", "模型把過去的答案背得太熟，碰到新的資料就失靈。"],
  ["緊急預備金", "3–6 個月的生活費，放在隨時能用的地方。投資之前要先存好。"],
  ["融資、當沖", "融資是借錢買股，當沖是同一天買進又賣出。風險很高，新手不要碰。"],
];
function renderGloss() {
  const qy = ($("#glossQ").value || "").trim().toLowerCase();
  const items = GLOSS.filter(([t, d]) => !qy || t.toLowerCase().includes(qy) || d.toLowerCase().includes(qy));
  $("#gloss").innerHTML = items.map(([t, d]) => `<div><dt>${esc(t)}</dt><dd>${esc(d)}</dd></div>`).join("");
  $("#glossEmpty").hidden = items.length > 0;
}

// ---- 給 AI 小老師的帳戶摘要
function accountSummary() {
  const A = S.accounts, lines = [`資料日期：結算到 ${S.last_processed}，報價 ${M.fetched}（起始日 ${S.start_date}，每本 100 萬）`];
  for (const k of acctKeys()) {
    const a = A[k];
    lines.push(`\n【${a.label}】總值 ${money(a.value)} 元（${pct(a.pnl_pct)}），現金 ${money(a.cash)} 元`);
    for (const p of a.positions) lines.push(`- ${p.name}(${p.code}) ${p.shares} 股，成本 ${p.cost}，現價 ${p.price}，市值 ${money(p.value)}，損益 ${pct(p.pnl_pct)}`);
    for (const o of a.pending) lines.push(`- 預約單：${SIDE[o.side]} ${o.name} ${o.shares ? o.shares + " 股" : "約 " + o.value + " 元"}，${AT[atOf(o)]}成交${o.note ? "（理由：" + o.note + "）" : ""}`);
    if (playerOf(k)) for (const t of a.trades.slice(0, 5)) if (t.note) lines.push(`- 最近交易 ${t.date} ${SIDE[t.side]} ${t.name}，理由：${t.note}`);
  }
  const picks = (S.ai.picks || []).filter((p) => p.chosen).map((p) => p.name).join("、");
  if (picks) lines.push(`\nAI 最近一次選股：${picks}`);
  return lines.join("\n");
}

// ================================================================ 個股資訊卡
let sheetCode = null;
async function openStock(code) {
  if (!S) return;
  const dlg = $("#sheet");
  sheetCode = code;
  const isIndex = code === "TAIEX", q = Q[code], sec = sectorOf(code);
  $("#sheetTitle").textContent = nameOf(code);
  $("#sheetMeta").textContent = isIndex ? "台灣加權股價指數" : `${code}${sec ? "・" + sec : ""}`;
  $("#sheetPrice").innerHTML = q ? `<span class="big">${price(q.price)}</span><span class="pill ${sign(q.pct)}">${pct(q.pct)}</span><span class="note">${q.chg > 0 ? "+" : q.chg < 0 ? MINUS : ""}${price(Math.abs(q.chg))}・${md(q.date)}</span>` : `<span class="note">沒有最新報價</span>`;
  const wl = store.get("watchlist", []);
  const star = $("#starBtn");
  star.hidden = isIndex;
  star.setAttribute("aria-pressed", String(wl.includes(code)));
  star.setAttribute("aria-label", wl.includes(code) ? "從自選股移除" : "加入自選股");
  $("#sheetButtons").hidden = isIndex;
  $("#cmpWrap").hidden = isIndex || code === "0050";
  $("#sheetFine").textContent = isIndex ? "加權指數不含股利。" : "價格已調整股票分割，但沒有加回股利，除息日會看到小缺口。";
  $("#sheetStats").innerHTML = ""; $("#sheetRange").textContent = "讀取走勢…"; $("#sheetMine").innerHTML = mineHTML(code);
  if (!dlg.open) { dlg.classList.remove("closing"); dlg.showModal(); }
  dlg.scrollTop = 0;
  try {
    const h = await loadHist(code);
    if (sheetCode !== code) return;
    await drawSheetChart(code, h);
    $("#sheetStats").innerHTML = statsHTML(code, h);
  } catch {
    $("#sheetRange").textContent = "這一檔沒有長期資料。";
    charts.sheetChart?.destroy(); delete charts.sheetChart;
  }
}
async function drawSheetChart(code, h) {
  const cmpOn = $("#cmpToggle").checked && code !== "TAIEX" && code !== "0050";
  let cmp = null;
  if (cmpOn) { try { cmp = await loadHist("0050"); } catch {} }
  if (sheetCode !== code) return;
  drawLongChart("sheetChart", code, h, { initial: store.get("sheetRange", "1年"), statsEl: $("#sheetRange"), cmp });
}
function mineHTML(code) {
  const out = [];
  for (const [k, who] of [...players().map((p) => [p.key, p.key === "me" ? "你" : p.short]), ["ai", "AI"]]) {
    if (!S.accounts[k]) continue;
    const p = S.accounts[k].positions.find((x) => x.code === code);
    if (p) out.push(`<span><b>${who}持有 ${money(p.shares)} 股</b>・成本 ${price(p.cost)}・損益 <span class="${sign(p.pnl)}">${signed(p.pnl)} 元（${pct(p.pnl_pct)}）</span></span>`);
  }
  const pick = (S.ai.picks || []).find((p) => p.code === code);
  if (pick) out.push(`<span>AI 這次的排名：第 <b>${pick.rank}</b> 名（共 ${S.ai.picks.length} 檔）${pick.chosen ? "，已選入" : ""}</span>`);
  return out.length ? `<div class="mine">${out.join("")}</div>` : "";
}
function statsHTML(code, h) {
  const n = h.c.length, last = h.c[n - 1], lastD = h.d[n - 1];
  const idxAgo = (months) => { const t = new Date(lastD); t.setMonth(t.getMonth() - months); const iso = t.toISOString().slice(0, 10); const i = h.d.findIndex((d) => d >= iso); return i < 0 ? 0 : i; };
  const i1 = idxAgo(12), yr = h.c.slice(i1);
  const hi = Math.max(...yr), lo = Math.min(...yr);
  const rets = [];
  for (let i = i1 + 1; i < n; i++) rets.push(h.c[i] / h.c[i - 1] - 1);
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1)) * Math.sqrt(252);
  let peak = yr[0], dd = 0;
  for (const v of yr) { peak = Math.max(peak, v); dd = Math.min(dd, v / peak - 1); }
  const i5 = idxAgo(60), yrs5 = (Date.parse(lastD) - Date.parse(h.d[i5])) / (365.25 * 864e5);
  const cagr5 = yrs5 > 4.5 ? (last / h.c[i5]) ** (1 / yrs5) - 1 : null;
  const cells = [
    ["一年漲跌", `<span class="${sign(last / h.c[i1] - 1)}">${pct(last / h.c[i1] - 1, 1)}</span>`],
    ["52 週最高", price(hi)], ["52 週最低", price(lo)],
    ["離一年高點", pct(last / hi - 1, 1)], ["年化波動", pct(vol, 0)], ["一年最大回檔", `<span class="down">${pct(dd, 1)}</span>`],
  ];
  if (cagr5 != null) cells.push(["五年年化", pct(cagr5, 1)]);
  if (code !== "TAIEX" && h.d[0] > "2005-01-31") cells.push(["資料起點", h.d[0].slice(0, 7)]);
  return cells.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
}
function closeSheet() {
  const dlg = $("#sheet");
  if (!dlg.open || dlg.classList.contains("closing")) return;
  if (reduced()) { dlg.close(); return; }
  dlg.classList.add("closing");
  setTimeout(() => { dlg.close(); dlg.classList.remove("closing"); }, 210);
}

// ================================================================ 搜尋
let spotSel = 0, spotItems = [];
function openSearch() {
  if (!S) return;
  const dlg = $("#spotlight");
  if (!dlg.open) dlg.showModal();
  const inp = $("#spotQ");
  inp.value = ""; spotRender(); inp.focus();
}
function spotRender() {
  const raw = $("#spotQ").value.trim(), qy = raw.toUpperCase();
  const all = [...new Set([...Object.keys(S.names), ...M.quotes.map((q) => q.code)])].filter((c) => c !== "TAIEX");
  const wl = store.get("watchlist", []);
  let list;
  if (!qy) list = [...wl, ...all.filter((c) => !wl.includes(c))].slice(0, 8);
  else {
    const score = (c) => (c === qy ? 0 : c.startsWith(qy) ? 1 : nameOf(c).toUpperCase().startsWith(qy) ? 2 : nameOf(c).toUpperCase().includes(qy) ? 3 : 9);
    list = all.map((c) => [c, score(c)]).filter(([, s]) => s < 9).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([c]) => c).slice(0, 8);
    if ("加權指數大盤TAIEX".includes(raw) || "TAIEX".startsWith(qy)) list.unshift("TAIEX");
  }
  spotItems = list; spotSel = 0;
  const ul = $("#spotList");
  ul.innerHTML = list.length ? list.map((c, i) => {
    const q = Q[c];
    return `<li role="option" id="spot-${i}" data-spot="${esc(c)}" aria-selected="${i === 0}"><span><b>${esc(nameOf(c))}</b> <small>${esc(c === "TAIEX" ? "指數" : c)}</small></span>${q ? `<span class="pill sm ${sign(q.pct)}">${pct(q.pct)}</span>` : ""}</li>`;
  }).join("") : `<li class="none">找不到「${esc(raw)}」。下單時可以直接輸入任何上市櫃股票代號。</li>`;
  if (list.length) $("#spotQ").setAttribute("aria-activedescendant", "spot-0"); else $("#spotQ").removeAttribute("aria-activedescendant");
}
function spotMove(d) {
  if (!spotItems.length) return;
  spotSel = (spotSel + d + spotItems.length) % spotItems.length;
  $$("#spotList li[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === spotSel)));
  $("#spotQ").setAttribute("aria-activedescendant", "spot-" + spotSel);
  $("#spot-" + spotSel)?.scrollIntoView({ block: "nearest" });
}
function spotPick(code) {
  $("#spotlight").close();
  if (code) openStock(code);
}

// ================================================================ 事件
function bind() {
  window.addEventListener("hashchange", go);
  // 點任何股票 → 打開資訊卡
  document.addEventListener("click", (e) => {
    const t = e.target;
    const row = t.closest("[data-code]");
    if (row && !t.closest("a")) { openStock(row.dataset.code); return; }
    if (t.closest("[data-open-search]")) { openSearch(); return; }
    if (t.closest("[data-focus-order]")) { $("#orderForm").code.focus(); return; }
    const spot = t.closest("[data-spot]");
    if (spot) spotPick(spot.dataset.spot);
  });
  $("#navTick").addEventListener("click", () => openStock("TAIEX"));
  $("#btnSearch").addEventListener("click", openSearch);
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); openSearch(); }
  });
  // 資訊卡
  const sheet = $("#sheet");
  sheet.addEventListener("cancel", (e) => { e.preventDefault(); closeSheet(); });
  sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
  $("#sheetClose").addEventListener("click", closeSheet);
  $("#starBtn").addEventListener("click", () => {
    const wl = store.get("watchlist", []), c = sheetCode, on = !wl.includes(c);
    store.set("watchlist", on ? [...wl, c] : wl.filter((x) => x !== c));
    $("#starBtn").setAttribute("aria-pressed", String(on));
    $("#starBtn").setAttribute("aria-label", on ? "從自選股移除" : "加入自選股");
    dirty.add("market");
    if (route.page === "market") renderWatchlist();
  });
  $("#cmpToggle").addEventListener("change", async () => { if (sheetCode) { try { await drawSheetChart(sheetCode, await loadHist(sheetCode)); } catch {} } });
  $(".ranges[data-for='sheetChart']").addEventListener("click", (e) => { const b = e.target.closest("button[data-r]"); if (b) store.set("sheetRange", b.dataset.r); });
  $("#sheetButtons").addEventListener("click", (e) => {
    const b = e.target.closest("[data-trade]");
    if (!b || !sheetCode) return;
    const code = sheetCode;
    $("#sheet").close();
    prefillOrder(b.dataset.trade, code);
  });
  // 搜尋
  const spot = $("#spotlight");
  spot.addEventListener("click", (e) => { if (e.target === spot) spot.close(); });
  $("#spotQ").addEventListener("input", spotRender);
  $("#spotQ").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); spotMove(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); spotMove(-1); }
    else if (e.key === "Enter") { e.preventDefault(); spotPick(spotItems[spotSel]); }
  });
  // 市場排序
  $("#sortSeg").addEventListener("click", (e) => { const b = e.target.closest("[data-sort]"); if (b) { store.set("quoteSort", b.dataset.sort); renderQuotes(); } });
  // 下單
  const f = $("#orderForm");
  f.addEventListener("input", estimate);
  f.addEventListener("submit", submitOrder);
  $(".chips").addEventListener("click", (e) => { const b = e.target.closest("[data-shares]"); if (b) { f.shares.value = b.dataset.shares; estimate(); } });
  // 學習
  $("#dcaFund").addEventListener("change", () => { fillDcaYears(); calcDCA(); });
  $("#dcaForm").addEventListener("input", (e) => { if (e.target.name !== "fund") calcDCA(); });
  $("#dcaForm").addEventListener("submit", (e) => e.preventDefault());
  $("#futForm").addEventListener("input", calcFuture);
  $("#futForm").addEventListener("submit", (e) => e.preventDefault());
  $("#labForm").addEventListener("change", showLab);
  $("#quizActions").addEventListener("click", (e) => { const c = e.target.closest("[data-choice]"); if (c) answer(c.dataset.choice); });
  $("#btnNextQuiz").addEventListener("click", newQuiz);
  $("#glossQ").addEventListener("input", renderGloss);
  $("#btnCopyCtx").addEventListener("click", async () => {
    const text = accountSummary();
    try { await navigator.clipboard.writeText(text); $("#copyMsg").textContent = "已複製，打開小老師後貼上。"; }
    catch { $("#copyMsg").textContent = "瀏覽器不讓複製，請再按一次或換個瀏覽器。"; }
  });
  // 深淺色切換：重畫圖表
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    themeCharts();
    Object.keys(charts).forEach((k) => { charts[k].destroy(); delete charts[k]; });
    dirty = new Set([...PAGES, ...SUBS.map((x) => "learn/" + x)]);
    renderRoute();
  });
}

// ================================================================ 啟動
function start() {
  legacyHash();
  initCharts();
  themeCharts();
  bind();
  go();
  load();
  setInterval(load, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
}
start();
