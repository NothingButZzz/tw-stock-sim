// 百萬模擬存摺：前端
const $ = (s, el = document) => el.querySelector(s);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const money = (n) => Math.round(n).toLocaleString("zh-TW");
const pct = (x, d = 2) => (x > 0 ? "+" : "") + (x * 100).toFixed(d) + "%";
const sign = (x) => (x > 0 ? "up" : x < 0 ? "down" : "");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SIDE = { buy: "買進", sell: "賣出", "buy-rejected": "買進失敗", "sell-rejected": "賣出失敗" };
const charts = {};
let S = null, pollTimer = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ---------------------------------------------------------------- 共用圖表設定
function baseOptions(yFmt) {
  const ink3 = css("--ink-3"), rule = css("--rule-soft");
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { position: "top", align: "start", labels: { color: css("--ink-2"), boxWidth: 14, boxHeight: 3, usePointStyle: false } },
      tooltip: { backgroundColor: css("--ink"), titleColor: css("--paper"), bodyColor: css("--paper"),
        callbacks: { label: (c) => ` ${c.dataset.label}：${yFmt(c.parsed.y)}` } },
    },
    scales: {
      x: { ticks: { color: ink3, maxTicksLimit: 7, maxRotation: 0 }, grid: { display: false }, border: { color: css("--rule") } },
      y: { ticks: { color: ink3, callback: yFmt }, grid: { color: rule }, border: { display: false } },
    },
    elements: { point: { radius: 0, hoverRadius: 5 }, line: { borderWidth: 2, tension: 0 } },
  };
}
function drawChart(id, cfg) {
  charts[id]?.destroy();
  charts[id] = new Chart(document.getElementById(id), cfg);
}
const series = (label, data, color, extra = {}) => ({ label, data, borderColor: color, backgroundColor: color, ...extra });

// ---------------------------------------------------------------- 讀取與更新
async function load() {
  try {
    S = await api("/api/state");
    render();
  } catch (e) {
    $("#statusText").textContent = "連不到伺服器：請確認 app.py 還開著";
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(load, S?.status?.busy ? 2500 : 60000);
}

function render() {
  renderStrip(); renderPassbook(); renderEquity();
  renderMarket(); renderAI(); renderMe(); renderQuizScore();
}

function renderStrip() {
  const t = S.market.quotes.find((q) => q.code === "TAIEX");
  $("#taiex").innerHTML = t
    ? `加權指數<span class="num">${t.price.toLocaleString("zh-TW", { maximumFractionDigits: 2 })}</span><span class="num ${sign(t.chg)}">${t.chg > 0 ? "▲" : t.chg < 0 ? "▼" : ""}${Math.abs(t.chg).toFixed(2)}（${pct(t.pct)}）</span><span class="muted small">${t.date}</span>`
    : "加權指數暫時抓不到";
  const st = S.status;
  $("#statusText").textContent = st.busy ? `更新中：${st.message}…` : st.error ? `更新失敗：${st.error}` : `帳本已更新到 ${S.last_processed}`;
  $("#btnUpdate").disabled = st.busy;
  $("#btnForceAI").disabled = st.busy;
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
      ${k === leader && A[k].pnl !== 0 ? `<span class="seal" aria-label="目前領先">領先</span>` : ""}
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
  const o = baseOptions((v) => (v / 10000).toFixed(1) + " 萬");
  drawChart("equityChart", { type: "line", data: { labels, datasets: [
    series("AI 帳戶", line("ai"), css("--s-ai")),
    series("我的帳戶", line("me"), css("--s-me")),
    series(A.bench.label, line("bench"), css("--s-bench"), { borderDash: [5, 4] }),
  ] }, options: o });
}

// ---------------------------------------------------------------- 盤勢
function renderMarket() {
  const m = S.market;
  const id = m.intraday || [];
  $("#intradayNote").textContent = id.length ? `最近一個交易日盤中走勢（每 5 分鐘）・抓取時間 ${m.fetched}` : "盤中資料暫時抓不到";
  if (id.length) {
    const first = id[0].v, last = id[id.length - 1].v;
    const color = last >= first ? css("--up") : css("--down");
    const o = baseOptions((v) => Math.round(v).toLocaleString("zh-TW"));
    o.plugins.legend.display = false;
    drawChart("intradayChart", { type: "line", data: { labels: id.map((p) => p.t), datasets: [series("加權指數", id.map((p) => p.v), color)] }, options: o });
  }
  const stocks = m.quotes.filter((q) => q.kind !== "index");
  const sorted = [...stocks].sort((a, b) => b.pct - a.pct);
  const li = (q) => `<li><span>${esc(q.name)}<span class="code">${q.code}</span></span><span class="num ${sign(q.pct)}">${pct(q.pct)}</span></li>`;
  $("#movers").innerHTML = `<ul aria-label="漲最多">${sorted.slice(0, 5).map(li).join("")}</ul><ul aria-label="跌最多">${sorted.slice(-5).reverse().map(li).join("")}</ul>`;
  $("#quoteTable").innerHTML = `<thead><tr><th>股票</th><th class="r">價格</th><th class="r">漲跌</th><th class="r">漲跌幅</th></tr></thead><tbody>` +
    stocks.map((q) => `<tr><td>${esc(q.name)}<span class="code">${q.code}</span></td><td class="r num">${q.price.toLocaleString("zh-TW")}</td>
      <td class="r num ${sign(q.chg)}">${q.chg > 0 ? "+" : ""}${q.chg.toFixed(2)}</td><td class="r num ${sign(q.pct)}">${pct(q.pct)}</td></tr>`).join("") + "</tbody>";
}

// ---------------------------------------------------------------- AI
const STATE_TXT = { done: "完成", running: "進行中", waiting: "等待" };
function renderAI() {
  const ai = S.ai;
  const d = S.config.days_to_rebalance;
  $("#aiCadence").textContent = d === null ? "AI 還沒做過第一次選股。" :
    d === 0 ? "這次更新後就會重新選股。" : `AI 每 ${S.config.rebalance} 個交易日重新選股一次，再過 ${d} 個交易日就輪到下一次。`;
  $("#pipeline").innerHTML = ai.pipeline.map((p) => `<li class="${p.status}">
    <span class="t">${esc(p.title)}</span><span class="state">${STATE_TXT[p.status]}${p.time ? "・" + p.time : ""}</span>
    <p class="d">${esc(p.desc)}</p>${p.detail ? `<p class="detail">${esc(p.detail)}</p>` : ""}</li>`).join("");
  const picks = ai.picks || [];
  const max = Math.max(...picks.map((p) => Math.abs(p.score)), 0.0001);
  $("#scoreTable").innerHTML = picks.length ? `<thead><tr><th>名次</th><th>股票</th><th class="r">分數</th><th style="width:22%"></th><th class="r">近 1 月</th><th class="r">近 3 月</th></tr></thead><tbody>` +
    picks.map((p) => `<tr class="${p.chosen ? "chosen" : ""}"><td class="num">${p.chosen ? `<span class="mini-seal" aria-label="選中">選</span>` : p.rank}</td>
      <td>${esc(p.name)}<span class="code">${p.code}</span></td><td class="r num">${p.score.toFixed(2)}</td>
      <td><div class="bar ${p.score < 0 ? "neg" : ""}" style="width:${(Math.abs(p.score) / max) * 100}%"></div></td>
      <td class="r num ${sign(p.r20)}">${pct(p.r20, 1)}</td><td class="r num ${sign(p.r60)}">${pct(p.r60, 1)}</td></tr>`).join("") + "</tbody>"
    : `<tbody><tr><td class="empty">AI 還沒打過分數。</td></tr></tbody>`;
  $("#aiBook").innerHTML = bookHTML(S.accounts.ai, false);
}

// ---------------------------------------------------------------- 存摺明細（AI 和我共用）
function bookHTML(a, cancellable) {
  const pos = a.positions.length ? `<table class="ledger"><caption>持股</caption><thead><tr><th>股票</th><th class="r">股數</th><th class="r">成本</th><th class="r">現價</th><th class="r">市值</th><th class="r">損益</th></tr></thead><tbody>` +
    a.positions.map((p) => `<tr><td>${esc(p.name)}<span class="code">${p.code}</span></td><td class="r num">${money(p.shares)}</td><td class="r num">${p.cost.toFixed(2)}</td>
      <td class="r num">${p.price}</td><td class="r num">${money(p.value)}</td><td class="r num ${sign(p.pnl)}">${p.pnl >= 0 ? "+" : ""}${money(p.pnl)}<br><span class="small">${pct(p.pnl_pct)}</span></td></tr>`).join("") + "</tbody></table>"
    : `<p class="empty small">還沒有持股。</p>`;
  const pend = a.pending.length ? `<table class="ledger"><caption>等待成交的預約單（下一個交易日開盤）</caption><tbody>` +
    a.pending.map((o, i) => `<tr><td class="${o.side === "buy" ? "up" : "down"}">${SIDE[o.side]}</td><td>${esc(o.name)}<span class="code">${esc(o.code)}</span></td>
      <td class="r num">${o.shares ? money(o.shares) + " 股" : o.value === "all" ? "全部現金" : "約 " + money(o.value) + " 元"}</td>
      <td class="small muted">${esc(o.note)}</td>${cancellable ? `<td><button class="linkbtn" data-cancel="${i}">取消</button></td>` : ""}</tr>`).join("") + "</tbody></table>" : "";
  const tr = a.trades.length ? `<table class="ledger"><caption>交易紀錄</caption><thead><tr><th>日期</th><th>動作</th><th>股票</th><th class="r">股數</th><th class="r">價格</th><th class="r">手續費＋稅</th><th class="r">實現損益</th></tr></thead><tbody>` +
    a.trades.map((t) => `<tr><td class="num">${t.date.slice(5)}</td><td class="${t.side.startsWith("buy") ? "up" : "down"}">${SIDE[t.side]}</td>
      <td>${esc(t.name)}${t.note ? `<br><span class="small muted">${esc(t.note)}</span>` : ""}</td><td class="r num">${money(t.shares)}</td><td class="r num">${t.price}</td>
      <td class="r num">${money(t.fee + t.tax)}</td><td class="r num ${sign(t.realized_pnl || 0)}">${t.realized_pnl != null ? money(t.realized_pnl) : ""}</td></tr>`).join("") + "</tbody></table>" : "";
  const inc = a.income.length ? `<table class="ledger"><caption>股利與分割</caption><tbody>` +
    a.income.map((x) => `<tr><td class="num">${x.date}</td><td>${esc(x.name)}</td><td>${x.type === "dividend" ? `每股 ${x.per_share} 元 × ${money(x.shares)} 股` : `1 股變 ${x.ratio} 股`}</td>
      <td class="r num up">${x.type === "dividend" ? "+" + money(x.amount) : ""}</td></tr>`).join("") + "</tbody></table>" : "";
  return `<div class="table-scroll">${pos}</div><div class="table-scroll">${pend}</div><div class="table-scroll">${tr}</div><div class="table-scroll">${inc}</div>`;
}

function renderMe() {
  $("#meBook").innerHTML = bookHTML(S.accounts.me, true);
}

// ---------------------------------------------------------------- 下單
let estTimer;
function estimate() {
  clearTimeout(estTimer);
  const f = $("#orderForm");
  const code = f.code.value.trim(), shares = +f.shares.value, side = f.side.value;
  if (!code || !(shares > 0)) { $("#estimate").textContent = ""; return; }
  estTimer = setTimeout(async () => {
    try {
      const e = await api(`/api/estimate?code=${encodeURIComponent(code)}&shares=${shares}&side=${side}`);
      $("#estimate").innerHTML = `${esc(e.name)} 最近收盤 <span class="num">${e.price}</span> 元，${money(shares)} 股約 <span class="num">${money(e.amount)}</span> 元<br>` +
        `手續費 <span class="num">${e.fee}</span> 元${side === "sell" ? `、證交稅 <span class="num">${e.tax}</span> 元，實拿約 <span class="num">${money(e.total)}</span> 元` : `，總共約 <span class="num">${money(e.total)}</span> 元`}` +
        (side === "buy" && e.total > S.accounts.me.cash ? `<br><span class="up">現金只有 ${money(S.accounts.me.cash)} 元，不夠喔</span>` : "");
    } catch (err) { $("#estimate").textContent = err.message; }
  }, 400);
}

async function submitOrder(ev) {
  ev.preventDefault();
  const f = ev.target, msg = $("#orderMsg");
  msg.className = "form-msg";
  try {
    await api("/api/order", { method: "POST", body: JSON.stringify({ side: f.side.value, code: f.code.value, shares: f.shares.value, note: f.note.value }) });
    msg.textContent = `已送出：${f.side.value === "buy" ? "買進" : "賣出"} ${f.code.value} ${f.shares.value} 股，下一個交易日開盤成交。`;
    f.reset(); $("#estimate").textContent = "";
    load();
  } catch (e) { msg.textContent = e.message; msg.classList.add("err"); }
}

// ---------------------------------------------------------------- 回測實驗室
async function runLab(ev) {
  ev.preventDefault();
  const f = ev.target;
  const body = { start_year: +f.start_year.value, top_n: +f.top_n.value, rebalance: +f.rebalance.value, exclude: f.exclude.checked };
  $("#btnLab").disabled = true;
  $("#labMsg").textContent = "回測中：下載歷史股價、一步一步模擬每一天…第一次大約 30–60 秒。";
  try {
    const { id } = await api("/api/backtest", { method: "POST", body: JSON.stringify(body) });
    let r;
    do { await new Promise((ok) => setTimeout(ok, 2000)); r = await api(`/api/backtest/${id}`); } while (r.status === "running");
    if (r.status !== "done") throw new Error(r.error || "回測失敗");
    showLab(r, body);
    $("#labMsg").textContent = "";
  } catch (e) { $("#labMsg").textContent = "回測失敗：" + e.message; }
  $("#btnLab").disabled = false;
}

function showLab(r, body) {
  $("#labResult").hidden = false;
  const o = baseOptions((v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + " 百萬" : (v / 1e4).toFixed(0) + " 萬"));
  o.scales.y.type = "logarithmic";
  const yLab = o.scales.y.ticks.callback;
  o.scales.y.ticks.callback = (v) => { const m = v / 10 ** Math.floor(Math.log10(v)); return [1, 2, 5].some((x) => Math.abs(m - x) < 1e-6) ? yLab(v) : ""; };
  drawChart("labChart", { type: "line", data: { labels: r.curve.map((p) => p.d), datasets: [
    series(`AI 選股（前 ${body.top_n} 名）`, r.curve.map((p) => p.ai), css("--s-ai")),
    series(`買 ${S.config.benchmark} 放著`, r.curve.map((p) => p.bench), css("--s-bench"), { borderDash: [5, 4] }),
    series("股票池平均買（參考）", r.curve.map((p) => p.ew), css("--s-bench"), { borderWidth: 1, borderDash: [1, 3] }),
  ] }, options: o });
  const rows = Object.keys(r.stats.ai);
  const cols = [["ai", "AI 選股"], ["bench", "買 0050"], ["ew", "股票池平均"]];
  $("#labStats").innerHTML = `<caption>100 萬的結果（已扣手續費與稅）</caption><thead><tr><th></th>${cols.map((c) => `<th class="r">${c[1]}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((k) => `<tr><td>${k}</td>${cols.map((c) => `<td class="r num">${r.stats[c[0]][k]}</td>`).join("")}</tr>`).join("") + "</tbody>";
  $("#labYearly").innerHTML = `<caption>每年報酬</caption><thead><tr><th>年</th><th class="r">AI</th><th class="r">0050</th><th class="r">誰贏</th></tr></thead><tbody>` +
    r.yearly.map((y) => `<tr><td class="num">${y.y}</td><td class="r num ${sign(y.ai)}">${pct(y.ai, 1)}</td><td class="r num ${sign(y.bench)}">${pct(y.bench, 1)}</td><td class="r">${y.ai > y.bench ? "AI" : "0050"}</td></tr>`).join("") + "</tbody>";
  const lose = r.yearly.filter((y) => y.ai < y.bench).length;
  $("#labLesson").innerHTML = `<p>這段期間 AI 總共付了 <strong>${money(r.fees)} 元</strong>的手續費和稅，而且有 <strong>${lose} 年</strong>輸給 0050。</p>` +
    (body.exclude ? `<p>你拿掉了「後來才大漲」的股票。成績變差多少，就是用今天名單回測時被<strong>倖存者偏差</strong>灌水的部分。真實世界的 AI 當年並不知道這些股票會變成贏家。</p>`
      : `<p>注意：股票池是用<strong>今天</strong>的大型股名單，裡面包含了後來才大漲的公司（例如世芯、奇鋐、緯穎）。這會讓回測看起來比實際好。勾選上面的選項再跑一次比較看看。</p>`) +
    `<p>另外要小心：一直換設定、只留成績最好的那組，大多只是挑到運氣好的組合（這叫<strong>過度擬合</strong>），拿去用在未來通常會變差。</p>` +
    `<p>回測只是參考。真正的考驗是上面那三本存摺：從今天開始、AI 和你都不知道未來的情況下，誰比較好。</p>`;
}

// ---------------------------------------------------------------- 猜漲跌
let quiz = null;
async function newQuiz() {
  quiz = null;
  $("#btnNextQuiz").hidden = true; $("#quizActions").hidden = true;
  $("#quizReveal").hidden = false;
  $("#quizReveal").textContent = "出題中…第一次要下載歷史股價，大約 30 秒。";
  quiz = await api("/api/quiz");
  $("#quizReveal").hidden = true; $("#quizActions").hidden = false;
  drawQuiz(quiz.series, null);
}
function drawQuiz(hist, fut) {
  const labels = [...hist.map((_, i) => i - hist.length + 1), ...(fut ? fut.slice(1).map((_, i) => i + 1) : [])];
  const o = baseOptions((v) => v.toFixed(0));
  o.scales.x.ticks.callback = function (v) { const l = this.getLabelForValue(v); return l == 0 ? "今天" : l + " 天"; };
  o.plugins.tooltip.callbacks.label = (c) => ` ${c.dataset.label}：${c.parsed.y.toFixed(1)}`;
  const ds = [series("過去 120 天（今天 = 100）", [...hist, ...(fut ? fut.slice(1).map(() => null) : [])], css("--ink-2"))];
  if (fut) {
    const end = fut[fut.length - 1];
    ds.push(series("之後 20 天", [...hist.slice(0, -1).map(() => null), ...fut], end >= 100 ? css("--up") : css("--down")));
  }
  drawChart("quizChart", { type: "line", data: { labels, datasets: ds }, options: o });
}
async function answerQuiz(choice) {
  $("#quizActions").hidden = true;
  const r = await api(`/api/quiz/${quiz.id}`, { method: "POST", body: JSON.stringify({ choice }) });
  drawQuiz(quiz.series, r.future);
  $("#quizReveal").hidden = false; $("#btnNextQuiz").hidden = false;
  $("#quizReveal").innerHTML = `<p><strong>${r.correct ? "猜對了" : "猜錯了"}。</strong>這是 <strong>${esc(r.name)}（${r.code}）</strong>，日期 ${r.date}。
    接下來 20 個交易日 <span class="num ${sign(r.ret)}">${pct(r.ret, 1)}</span>，同期 0050 <span class="num ${sign(r.bench_ret)}">${pct(r.bench_ret, 1)}</span>。</p>`;
  S.quiz = r.quiz; renderQuizScore();
}
function renderQuizScore() {
  const z = S.quiz;
  const acc = z.played ? z.correct / z.played : 0;
  $("#quizScore").innerHTML = `<div class="score-grid">
    <div>玩了幾題<span class="num">${z.played}</span></div>
    <div>答對率<span class="num">${z.played ? (acc * 100).toFixed(0) + "%" : "—"}</span></div>
    <div>你的累積報酬<span class="num ${sign(z.my_return)}">${pct(z.my_return, 1)}</span></div>
    <div>每題都買的累積報酬<span class="num ${sign(z.always_buy_return)}">${pct(z.always_buy_return, 1)}</span></div></div>`;
}

// ---------------------------------------------------------------- 分頁
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "tab-" + name));
  try { localStorage.setItem("tab", name); } catch {}
  if (name === "quiz" && !quiz) newQuiz().catch((e) => ($("#quizReveal").hidden = false, $("#quizReveal").textContent = "題目載入失敗：" + e.message));
  Object.values(charts).forEach((c) => c.resize());
}

// ---------------------------------------------------------------- 啟動
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
$("#btnUpdate").addEventListener("click", async () => { await api("/api/update", { method: "POST", body: "{}" }); setTimeout(load, 500); });
$("#btnForceAI").addEventListener("click", async () => { await api("/api/update", { method: "POST", body: JSON.stringify({ force_ai: true }) }); showTab("ai"); setTimeout(load, 500); });
$("#orderForm").addEventListener("input", estimate);
$("#orderForm").addEventListener("submit", submitOrder);
$("#meBook").addEventListener("click", async (e) => { const i = e.target.dataset.cancel; if (i !== undefined) { try { await api("/api/cancel", { method: "POST", body: JSON.stringify({ index: +i }) }); } catch (err) { $("#orderMsg").textContent = err.message; } load(); } });
$("#labForm").addEventListener("submit", runLab);
$("#quizActions").addEventListener("click", (e) => { const c = e.target.dataset.choice; if (c) answerQuiz(c); });
$("#btnNextQuiz").addEventListener("click", newQuiz);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => S && render());

let saved = "market";
try { saved = localStorage.getItem("tab") || "market"; } catch {}
showTab(saved);
api("/api/update", { method: "POST", body: "{}" }).catch(() => {}).finally(() => setTimeout(load, 300));
