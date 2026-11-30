const $ = id => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
const fmt = (x, d = 0) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const rateText = r => fmt(r, 1);
const pct = x => `${Math.round(x * 100)}%`;
const range = v => pct(v.low) === pct(v.high) ? pct(v.at) : `${pct(v.low)}–${pct(v.high)}`;
// Canvas can't read light-dark(), so let the browser resolve the color on an element first
function css(name) {
  const t = $("tip");
  t.style.outlineColor = `var(${name})`;
  return getComputedStyle(t).outlineColor;
}

// Everything shown comes from a data file, so it only ever enters the page as text
function el(tag, attrs = {}, text) {
  const e = document.createElementNS(["svg", "g", "path", "line", "rect", "circle", "text"].includes(tag) ? NS : "http://www.w3.org/1999/xhtml", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
function legend(node, items) {
  node.replaceChildren(...items.map(([color, label, value]) => {
    const s = el("span"), key = el("i");
    key.style.cssText = color;
    s.append(key, label);
    if (value !== undefined) s.append(" ", el("b", {}, value));
    return s;
  }));
}
function tip(event, lines) {
  const t = $("tip");
  if (!event) { t.hidden = true; return; }
  t.replaceChildren(el("b", {}, lines[0]), ...lines.slice(1).map(l => el("div", {}, l)));
  t.hidden = false;
  t.style.left = Math.max(8, Math.min(event.clientX + 14, innerWidth - t.offsetWidth - 8)) + "px";
  t.style.top = Math.max(8, Math.min(event.clientY + 14, innerHeight - t.offsetHeight - 8)) + "px";
}
function ticks(max, n) {
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(k => k * mag).find(s => s >= raw);
  return Array.from({ length: Math.floor(max / step + 1e-9) + 1 }, (_, i) => i * step);
}

let data, runs, cur, time = 0, speed = 5, playing = false, lastFrame = 0, slots = 1;

function prepare(run) {
  const sorted = a => a.filter(x => x !== null).sort((x, y) => x - y);
  run.launchS = sorted(run.launch);
  run.finishS = sorted(run.finish);
  // A request that never produced a token stays "waiting" until it ends
  run.firstS = sorted(run.first.map((f, i) => f === null ? run.finish[i] : f));
  run.lane = Calc.lanes(run);
  run.lanes = Math.max(...run.lane) + 1;
  run.end = run.finishS[run.finishS.length - 1];
  run.sendEnd = run.launchS[run.launchS.length - 1];
  const repeats = runs.filter(r => r.rate === run.rate);
  run.label = rateText(run.rate) + (repeats.length > 1 ? ` #${repeats.indexOf(run) + 1}` : "");
}
const inFlight = (r, t) => Calc.countUpTo(r.launchS, t) - Calc.countUpTo(r.finishS, t);
const waiting = (r, t) => Calc.countUpTo(r.launchS, t) - Calc.countUpTo(r.firstS, t);

// ---------- Replay ----------
function drawDots() {
  const c = $("dots"), W = c.clientWidth, H = c.clientHeight, dpr = devicePixelRatio || 1;
  c.width = W * dpr; c.height = H * dpr;
  const g = c.getContext("2d");
  g.scale(dpr, dpr);
  let cols = 1, cell = 1;
  for (let k = 1; k <= slots; k++) {  // largest square cell that fits every slot
    const size = Math.min(W / k, H / Math.ceil(slots / k));
    if (size > cell) { cell = size; cols = k; }
  }
  const state = new Uint8Array(slots);
  for (let i = 0; i < cur.launch.length && cur.launch[i] <= time; i++)
    if (cur.finish[i] > time) state[cur.lane[i]] = cur.first[i] !== null && cur.first[i] <= time ? 2 : 1;
  const colors = [css("--empty"), css("--wait"), css("--gen")];
  const d = Math.max(1, cell - 2);
  for (let k = 0; k < slots; k++) {
    g.fillStyle = colors[state[k]];
    g.beginPath();
    g.roundRect((k % cols) * cell, Math.floor(k / cols) * cell, d, d, d / 4);
    g.fill();
  }
  const w = waiting(cur, time), n = inFlight(cur, time);
  legend($("now"), [["background:var(--gen)", "Generating", fmt(n - w)], ["background:var(--wait)", "Waiting for first token", fmt(w)]]);
}

let areaX;  // pixel -> seconds and back, for the playhead and dragging
function drawArea() {
  const s = $("area"), W = s.clientWidth, H = s.clientHeight, m = { l: 46, r: 14, t: 20, b: 40 };
  s.replaceChildren();
  const N = 400, ts = Array.from({ length: N + 1 }, (_, i) => i / N * cur.end);
  const tot = ts.map(t => inFlight(cur, t)), wait = ts.map(t => waiting(cur, t));
  const yMax = Math.max(4, ...tot) * 1.08;
  const x = t => m.l + t / cur.end * (W - m.l - m.r), y = v => H - m.b - v / yMax * (H - m.t - m.b);
  areaX = { to: x, from: px => Math.max(0, Math.min(cur.end, (px - m.l) / (W - m.l - m.r) * cur.end)) };
  const st = cur.stability;
  const fitEnd = cur.window_end, fitStart = st ? fitEnd - st.judged_seconds : 0;

  if (st) s.append(el("rect", { x: x(0), y: m.t, width: x(fitStart) - x(0), height: H - m.t - m.b, fill: "var(--shade)" }));
  for (const v of ticks(yMax, 6)) {
    s.append(el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }),
      el("text", { x: m.l - 8, y: y(v) + 4, "text-anchor": "end" }, fmt(v)));
  }
  for (const t of ticks(cur.end, W < 450 ? 4 : 7)) s.append(el("text", { x: x(t), y: H - m.b + 18, "text-anchor": "middle" }, fmt(t)));
  s.append(el("text", { x: (m.l + W - m.r) / 2, y: H - 4, "text-anchor": "middle" }, "seconds into the run"));
  const band = (top, bottom) => "M" + ts.map((t, i) => `${x(t).toFixed(1)},${y(top[i]).toFixed(1)}`).join("L")
    + "L" + ts.map((t, i) => `${x(t).toFixed(1)},${y(bottom[i]).toFixed(1)}`).reverse().join("L") + "Z";
  const gen = tot.map((v, i) => v - wait[i]);
  s.append(el("path", { d: band(gen, gen.map(() => 0)), fill: "var(--gen)", "fill-opacity": .75 }),
    el("path", { d: band(tot, gen), fill: "var(--wait)", "fill-opacity": .85 }));
  if (st) {
    // The fitted line passes through the mean of the points it was fitted to
    let mean = 0;
    for (let i = 0; i < 200; i++) mean += inFlight(cur, fitStart + i / 199 * (fitEnd - fitStart)) / 200;
    const half = st.backlog_growth / 2;
    s.append(el("line", { x1: x(fitStart), y1: y(mean - half), x2: x(fitEnd), y2: y(mean + half), stroke: "var(--surface)", "stroke-width": 5, "stroke-linecap": "round" }),
      el("line", { x1: x(fitStart), y1: y(mean - half), x2: x(fitEnd), y2: y(mean + half), stroke: "var(--ink)", "stroke-width": 2, "stroke-linecap": "round" }));
  }
  s.append(el("line", { x1: x(cur.sendEnd), x2: x(cur.sendEnd), y1: m.t, y2: H - m.b, stroke: "var(--axis)" }),
    el("text", { x: x(cur.sendEnd) + (x(cur.sendEnd) > W * .7 ? -5 : 5), y: m.t - 6, "text-anchor": x(cur.sendEnd) > W * .7 ? "end" : "start" }, "last request sent"));
  s.append(el("line", { id: "head", y1: m.t, y2: H - m.b, stroke: "var(--ink)", "stroke-width": 1.5 }));
  legend($("area-legend"), [["background:var(--gen)", "Generating"], ["background:var(--wait)", "Waiting for first token"],
    ...(st ? [["background:var(--shade);border:1px solid var(--axis)", "Warm-up, skipped"], ["background:var(--ink);height:2px;vertical-align:middle", "Fitted trend"]] : [])]);
}
function drawTime() {
  const px = areaX.to(time);
  $("head").setAttribute("x1", px); $("head").setAttribute("x2", px);
  $("scrub").value = time;
  $("clock").textContent = `${fmt(time, 1)} s of ${fmt(cur.end, 0)} s`;
  drawDots();
}
function setTime(t) { time = Math.max(0, Math.min(cur.end, t)); drawTime(); }
function setPlaying(on) {
  playing = on;
  $("play").textContent = on ? "Pause" : "Play";
  if (on) { if (time >= cur.end) time = 0; lastFrame = null; requestAnimationFrame(frame); }
}
function frame(now) {
  if (!playing) return;
  if (lastFrame !== null) setTime(time + (now - lastFrame) / 1e3 * speed);
  lastFrame = now;
  if (time >= cur.end) setPlaying(false); else requestAnimationFrame(frame);
}
function growth(run) { return run.stability.backlog_growth / run.stability.offered_rps / run.stability.judged_seconds; }
function select(run) {
  cur = run;
  time = Math.min(time || run.end * .5, run.end);
  for (const b of $("rates").querySelectorAll("button")) b.setAttribute("aria-pressed", b.run === run);
  for (const tr of document.querySelectorAll("#table tbody tr")) tr.classList.toggle("on", tr.run === run);
  const st = run.stability;
  $("replay-title").textContent = `${rateText(run.rate)} requests arriving per second`;
  $("replay-note").textContent = `${fmt(run.launch.length)} requests over ${fmt(run.sendEnd)} s. Drag across the chart or press Play.`;
  $("fit-note").textContent = !st ? "" : `${st.stable ? "Keeping up" : "Falling behind"}: after warm-up, requests in flight ${growth(run) < 0 ? "shrank" : "grew"} by ${fmt(Math.abs(growth(run)) * 100, 1)}% of arrivals. The limit is ${pct(data.stability_tolerance)}.`
    + (st.warmup > run.sendEnd / 2 ? " Slow requests lasted over half the run, so some of this could be ramp-up." : "");
  $("scrub").max = run.end;
  drawArea(); drawTime();
}

// ---------- SLO explorer ----------
const SCALE = { ttft: [20, 10000], tpot: [5, 200] };  // ms, slider range
const toMs = (id, v) => { const [a, b] = SCALE[id]; const ms = a * (b / a) ** (v / 1000); return +ms.toPrecision(2); };
const toSlider = (id, ms) => { const [a, b] = SCALE[id]; return Math.round(1000 * Math.log(ms / a) / Math.log(b / a)); };
const target = id => $("use-" + id).checked ? toMs(id, $(id).value) : null;

function drawSlo() {
  const T = target("ttft"), P = target("tpot");
  for (const id of ["ttft", "tpot"]) { $(id).disabled = !$("use-" + id).checked; $(id + "-out").textContent = target(id) === null ? "any" : `${fmt(target(id))} ms`; }
  const V = runs.map(r => Calc.judge(r, T, P, data.attainment)), k = Calc.knee(runs, V);
  const goal = T === null && P === null ? "With no latency targets" : `For ${pct(data.attainment)} of requests to meet ${T !== null && P !== null ? "both targets" : "the target"}`;
  $("verdict").textContent = k.pass === null ? `${goal}: even ${rateText(k.fail)} req/s, the lowest rate tested, is ${k.mixed ? "undecided (its probes disagree)" : "too much"}.`
    : `${goal}, this server sustains ${rateText(k.pass)} req/s` + (k.fail === null ? ", the highest rate tested." : k.mixed ? `. At ${rateText(k.fail)} its probes disagree.` : ` and not ${rateText(k.fail)}. Nothing in between was tested.`);
  // The answer rests on these two rates, so say so if either could change
  const shaky = [k.pass, k.fail].filter(rate => rate !== null && V.some((v, i) => runs[i].rate === rate && v.lagMatters));
  if (shaky.length) $("verdict").textContent += ` Client lag could change the result at ${shaky.map(rateText).join(" and ")}.`;

  const s = $("slo"), W = s.clientWidth, H = s.clientHeight, m = { l: 50, r: 26, t: 14, b: 42 };
  s.replaceChildren();
  const r0 = Math.log(runs[0].rate), r1 = Math.log(runs[runs.length - 1].rate);
  const x = r => m.l + 14 + (Math.log(r) - r0) / ((r1 - r0) || 1) * (W - m.l - m.r - 14), y = v => H - m.b - v * (H - m.t - m.b);
  for (const v of [0, .25, .5, .75, 1]) s.append(el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)" }),
    el("text", { x: m.l - 8, y: y(v) + 4, "text-anchor": "end" }, pct(v)));
  s.append(el("line", { x1: m.l, x2: W - m.r, y1: y(data.attainment), y2: y(data.attainment), stroke: "var(--ink)" }),
    el("text", { x: m.l + 6, y: y(data.attainment) + 17, class: "strong" }, `${pct(data.attainment)} needed`));
  for (const v of [.5, 1, 2, 5, 10, 20, 50, 100]) if (Math.log(v) >= r0 - .1 && Math.log(v) <= r1 + .1)
    s.append(el("text", { x: x(v), y: H - m.b + 18, "text-anchor": "middle" }, v));
  s.append(el("text", { x: (m.l + W - m.r) / 2, y: H - 4, "text-anchor": "middle" }, "requests arriving per second (log scale)"));

  const mean = [...new Set(runs.map(r => r.rate))].map(rate => { const a = V.filter((_, i) => runs[i].rate === rate); return [x(rate), y(a.reduce((q, v) => q + v.at, 0) / a.length)]; });
  s.append(el("path", { d: "M" + mean.map(p => p.join(",")).join("L"), fill: "none", stroke: "var(--gen)", "stroke-width": 2, "stroke-linejoin": "round" }));
  runs.forEach((r, i) => {
    const v = V[i], cx = x(r.rate), cy = y(v.at);
    const say = [`${r.label} req/s: ${pct(v.at)} meet the targets`, `${range(v)} allowing for client lag`, `${v.stable ? "Keeping up" : "Falling behind"}. ${v.pass ? "Passes" : "Fails"}${v.lagMatters ? ", but lag could flip that" : ""}.`];
    const g = el("g", { tabindex: 0, role: "button", "aria-label": say.join(". ") });
    g.style.cursor = "pointer";
    g.append(el("line", { x1: cx, x2: cx, y1: y(v.low), y2: y(v.high), stroke: "var(--ink2)", "stroke-width": 2 }));
    // Shape says whether it keeps up, fill says whether lag could change the verdict
    const look = { fill: v.lagMatters ? "var(--surface)" : "var(--gen)", stroke: v.lagMatters ? "var(--gen)" : "var(--surface)", "stroke-width": 2 };
    g.append(v.stable ? el("circle", { cx, cy, r: 6, ...look }) : el("rect", { x: cx - 5.5, y: cy - 5.5, width: 11, height: 11, transform: `rotate(45 ${cx} ${cy})`, ...look }),
      el("circle", { cx, cy, r: 14, fill: "transparent" }));
    g.addEventListener("pointermove", e => tip(e, say));
    g.addEventListener("pointerleave", () => tip(null));
    g.addEventListener("focus", () => { const b = g.getBoundingClientRect(); tip({ clientX: b.right, clientY: b.top }, say); });
    g.addEventListener("blur", () => tip(null));
    g.addEventListener("click", () => select(r));
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(r); } });
    s.append(g);
  });
  legend($("slo-legend"), [["background:var(--gen);border-radius:50%", "Keeping up"], ["background:var(--gen);transform:rotate(45deg);border-radius:0", "Falling behind"],
    ["border:2px solid var(--gen);border-radius:50%", "Client lag could flip pass/fail"], ["background:var(--ink2);width:2px;border-radius:0", "Range allowing for lag"]]);

  const ms = (d, q) => d ? fmt(d[q] * 1e3) : "–";
  const head = ["Rate (req/s)", "First token p50 / p99 (ms)", "Per token p50 / p99 (ms)", "Meet targets", "Allowing for lag", "Client lag p99 (ms)", "Keeping up?", "Verdict"];
  const body = runs.map((r, i) => {
    const v = V[i], tr = el("tr");
    tr.run = r;
    tr.classList.toggle("on", r === cur);
    const lag = r.client.loop_lag_p99;
    tr.append(...[r.label, `${ms(r.ttft, "p50")} / ${ms(r.ttft, "p99")}`, `${ms(r.tpot, "p50")} / ${ms(r.tpot, "p99")}`, pct(v.at), range(v),
      lag === null ? "–" : fmt(lag * 1e3, 1), v.stable ? "yes" : "no", (v.pass ? "✓ passes" : "✕ fails") + (v.lagMatters ? " (lag could flip)" : "")].map(t => el("td", {}, t)));
    tr.addEventListener("click", () => select(r));
    return tr;
  });
  const thead = el("thead"), hr = el("tr"), tbody = el("tbody");
  hr.append(...head.map(h => el("th", { scope: "col" }, h))); thead.append(hr); tbody.append(...body);
  $("table").replaceChildren(thead, tbody);
}

// ---------- Start ----------
function headline() {
  const rates = [...new Set(runs.map(r => r.rate))];
  const at = rate => runs.filter(r => r.rate === rate && r.stability).map(r => r.stability.stable);
  const firstBad = rates.findIndex(r => at(r).some(v => !v));
  if (firstBad < 0) return `This server kept up at every rate tested, up to ${rateText(rates[rates.length - 1])} requests per second`;
  if (firstBad === 0) return `This server fell behind at ${rateText(rates[0])} requests per second, the lowest rate tested`;
  const firm = rates.slice(firstBad).find(r => at(r).every(v => !v));
  return `This server keeps up at ${rateText(rates[firstBad - 1])} requests per second` + (firm ? ` and falls behind by ${rateText(firm)}` : ` and is undecided at ${rateText(rates[firstBad])}`);
}
async function start() {
  const name = new URLSearchParams(location.search).get("run") || "lambda-h100-pcie";
  if (!/^[\w-]+$/.test(name)) throw new Error("bad run name");
  const res = await fetch(`data/${name}.json`);
  if (!res.ok) throw new Error(`no data file for "${name}"`);
  data = await res.json();
  runs = data.runs;
  runs.forEach(prepare);
  slots = Math.max(...runs.map(r => r.lanes));
  $("headline").textContent = headline();
  $("subtitle").textContent = `${data.title}. Prompts from ${data.dataset === "sharegpt" ? "ShareGPT" : data.dataset}, ${fmt(runs.reduce((n, r) => n + r.launch.length, 0))} requests in ${runs.length} runs.`;
  $("rates").append(el("span", {}, "Replay at (req/s)"), ...runs.map(r => { const b = el("button", {}, r.label); b.run = r; b.onclick = () => select(r); return b; }));
  $("speeds").append(...[1, 5, 10].map(v => { const b = el("button", { "aria-pressed": v === speed }, `${v}×`); b.onclick = () => { speed = v; for (const c of $("speeds").children) c.setAttribute("aria-pressed", c === b); }; return b; }));
  $("ttft").value = toSlider("ttft", 500); $("tpot").value = toSlider("tpot", 50);
  for (const id of ["ttft", "tpot", "use-ttft", "use-tpot"]) $(id).addEventListener("input", drawSlo);
  $("play").onclick = () => setPlaying(!playing);
  $("scrub").addEventListener("input", e => setTime(+e.target.value));
  const drag = e => { if (e.type === "pointerdown" || e.buttons) setTime(areaX.from(e.clientX - $("area").getBoundingClientRect().left)); };
  $("area").addEventListener("pointerdown", drag);
  $("area").addEventListener("pointermove", e => {
    drag(e);
    const t = areaX.from(e.clientX - $("area").getBoundingClientRect().left), w = waiting(cur, t), n = inFlight(cur, t);
    tip(e, [`${fmt(n)} in flight at ${fmt(t, 1)} s`, `${fmt(n - w)} generating`, `${fmt(w)} waiting for first token`]);
  });
  $("area").addEventListener("pointerleave", () => tip(null));
  const worst = Math.max(...runs.map(r => r.client.loop_lag_p99 || 0));
  $("trust").textContent = `Each rate was probed for about a minute, mostly once, so verdicts near the limit are uncertain. `
    + `Our own client also stamps tokens late when it's busy, by up to ${fmt(worst * 1e3)} ms (p99) in these runs. The vertical ranges show how far that could move each result, treating p99 lag as the worst case; real lag can be larger. `
    + `The targets are checked against runs that had already finished, so only tested rates get an answer.`;
  drawSlo();
  select(runs.filter(r => r.stability && !r.stability.stable).pop() || runs[runs.length - 1]);
  const redraw = () => { drawArea(); drawTime(); drawSlo(); };
  new ResizeObserver(redraw).observe(document.querySelector("main"));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawDots);
}
start().catch(e => {
  $("headline").textContent = "Couldn't load the run";
  $("subtitle").textContent = location.protocol === "file:" ? "Browsers block data files opened from disk. Run: python -m http.server -d docs" : String(e.message);
});
