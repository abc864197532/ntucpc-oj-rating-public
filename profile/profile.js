(() => {
  "use strict";

  const N_CHOICES = [25, 50, 100];
  const DIMS = [
    { key: "difficulty", label: "總難度", short: "總" },
    { key: "thinking", label: "思維", short: "思" },
    { key: "implementation", label: "實作", short: "實" },
    { key: "knowledge", label: "知識", short: "知" },
  ];
  const DIM = Object.fromEntries(DIMS.map((d) => [d.key, d]));

  const PROBLEMS = new Map();
  for (const p of window.RATING_DATA.problems) PROBLEMS.set(p.id, p);

  const $ = (sel) => document.querySelector(sel);
  // Where user lookups go: <meta name="profile-api"> empty = this server, "off" = none, else that server's URL.
  const API = (document.querySelector('meta[name="profile-api"]')?.content || "").trim();
  const apiUrl = (uid) => `${API ? API.replace(/\/+$/, "") + "/" : ""}api/user/${encodeURIComponent(uid)}`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
  const SVG = "http://www.w3.org/2000/svg";

  const state = { user: null, dim: "difficulty", half: true, n: 50, view: "top" };
  let CLASSES = null;                 // profile/classes.json, loaded at start
  const openClasses = new Set();      // "track:level" keys whose problem list is shown
  const ALL_RATED = [...PROBLEMS.values()].filter((p) => typeof p.difficulty === "number");

  // ---------- scores ----------
  const score = (p, f) => (state.half && p.half ? p.half[f] : p[f]);
  const level = (v) => Math.min(10, Math.max(1, Math.floor(v)));
  // Level of a score in one dimension: totals by integer part; T/I/K half points (n + 1/3, n + 2/3)
  // belong to the main score they lean to ("n+" -> n, "(n+1)-" -> n+1), as the badges show them.
  const levelIn = (v, dim) => (dim === "difficulty" ? level(v) : level(Math.round(v)));
  // Totals keep one decimal; T/I/K half points (n + 1/3, n + 2/3) read as "n+" / "(n+1)-" like the main site.
  const fmt = (v, dim = "difficulty") => {
    if (dim === "difficulty") return v.toFixed(1);
    if (Number.isInteger(v)) return String(v);
    return v - Math.floor(v) < 0.5 ? `${Math.floor(v)}+` : `${Math.ceil(v)}-`;
  };
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

  function ratedSolved() {
    return state.user.solved.map((id) => PROBLEMS.get(id)).filter((p) => p && typeof p.difficulty === "number");
  }

  // Top problems by one dimension; ties by total difficulty, then by problem id.
  function topBy(list, dim, n = state.n) {
    return [...list]
      .sort((a, b) => score(b, dim) - score(a, dim) || score(b, "difficulty") - score(a, "difficulty") || a.id - b.id)
      .slice(0, n);
  }

  function badge(v, dim) {
    if (typeof v !== "number") return `<span class="badge none">–</span>`;
    if (dim === "difficulty") {
      const [i, d] = v.toFixed(1).split(".");
      return `<span class="badge d${level(v)}">${i}<span class="dec">.${d}</span></span>`;
    }
    // A half point is colored by the main score it leans to (n+ -> n, (n+1)- -> n+1), as on the main site.
    return `<span class="badge sm d${levelIn(v, dim)}">${fmt(v, dim)}</span>`;
  }

  // ---------- fetching ----------
  let loadSeq = 0;   // only the latest query may update the page
  // Same rule as the server; checked here too because the browser would resolve "." and ".." in the URL itself.
  const USER_ID = /^(?!\.)(?!.*\.\.)[A-Za-z0-9_.-]{1,64}$/;
  async function load(uid) {
    const seq = ++loadSeq;
    const status = $("#status");
    if (!USER_ID.test(uid)) {
      status.className = "status error";
      status.textContent = uid ? "使用者 ID 只能包含英文字母、數字與 _ . -（最多 64 字，不能以 . 開頭或含 ..）。"
        : "請輸入使用者 ID。";
      return;
    }
    status.className = "status";
    status.textContent = `正在讀取 ${uid} 的解題狀況…`;
    $("#go").disabled = true;
    try {
      const resp = await fetch(apiUrl(uid), { cache: "no-store" });
      if (!(resp.headers.get("Content-Type") || "").includes("application/json")) {
        throw new Error("查詢服務沒有啟動。這個頁面要用 python3 server.py 開啟網站才能查詢。");
      }
      const data = await resp.json();
      if (seq !== loadSeq) return;
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      state.user = data;
      writeHash();
      status.textContent = `已讀取（${data.fetched_at}）`;
      render();
    } catch (error) {
      if (seq !== loadSeq) return;
      status.className = "status error";
      status.textContent = `讀取失敗：${error.message}`;
      $("#result").hidden = true;
    } finally {
      $("#go").disabled = false;
    }
  }

  // ---------- rendering ----------
  function render() {
    const u = state.user;
    if (!u) return;
    $("#result").hidden = false;
    const rated = ratedSolved();
    const known = u.solved.filter((id) => PROBLEMS.has(id)).length;

    $("#user-name").innerHTML = u.nickname && u.nickname !== u.id
      ? `${esc(u.nickname)}<small>${esc(u.id)}</small>` : esc(u.id);
    $("#user-link").href = `https://oj.ntucpc.org/users/${encodeURIComponent(u.id)}`;
    const facts = [
      ["AC 題數", u.solved.length],
      ["其中已評分", rated.length],
      ["跳過或未評分", known - rated.length],
      ["不在難度表", u.solved.length - known],
      ["嘗試未過", u.tried.length],
    ];
    $("#facts").innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");

    renderTiles(rated);
    const top = topBy(rated, state.dim);
    renderDist(rated, top);
    renderCurve(top);
    renderTable(top);
    renderClasses();
  }

  function renderTiles(rated) {
    $("#tiles").innerHTML = DIMS.map((d) => {
      const top = topBy(rated, d.key);
      const vals = top.map((p) => score(p, d.key));
      const avg = mean(vals);
      const ceil = mean(topBy(ALL_RATED, d.key).map((p) => score(p, d.key)));
      const sub = vals.length
        ? `最高 ${fmt(vals[0], d.key)}・第 ${vals.length} 名 ${fmt(vals[vals.length - 1], d.key)}`
        : "沒有已評分的 AC 題";
      return `<button type="button" class="tile" data-dim="${d.key}" aria-pressed="${d.key === state.dim}">
        <span class="t-label">${d.label}・前 ${Math.min(state.n, vals.length)} 題平均</span>
        <span class="t-value">${vals.length ? avg.toFixed(2) : "–"}</span>
        <span class="t-sub">${sub}</span>
        <span class="t-sub">全站上限 ${ceil.toFixed(2)}（達 ${Math.round((avg / ceil) * 100)}%）</span>
        <span class="t-bar" title="長條＝平均／10，刻線＝全站上限"><i style="width:${avg * 10}%;background:var(--d${level(avg || 1)})"></i><b style="left:${ceil * 10}%"></b></span>
      </button>`;
    }).join("");
  }

  function el(tag, attrs, parent) {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (parent) parent.appendChild(node);
    return node;
  }

  // Tick step from 1/2/5 x 10^k giving at most 5 intervals.
  function niceStep(v) {
    const base = Math.pow(10, Math.floor(Math.log10(Math.max(1, v / 5))));
    for (const m of [1, 2, 5, 10]) if (m * base * 5 >= v) return m * base;
    return 10 * base;
  }

  // Bar per level (1-10) of the selected dimension: top-N part solid, the rest faded on top.
  function renderDist(rated, top) {
    const d = DIM[state.dim];
    $("#top-key").textContent = `前 ${state.n} 題`;
    $("#dist-title").textContent = `${d.label}等級分布（全部已評分 AC 題）`;
    const host = $("#dist-chart");
    host.innerHTML = "";
    const W = Math.max(280, host.clientWidth), H = 240;
    const m = { l: 34, r: 8, t: 18, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const all = Array(11).fill(0), inTop = Array(11).fill(0);
    for (const p of rated) all[levelIn(score(p, d.key), d.key)]++;
    for (const p of top) inTop[levelIn(score(p, d.key), d.key)]++;
    const step = niceStep(Math.max(1, ...all));
    const yMax = Math.ceil(Math.max(1, ...all) / step) * step;
    const y = (v) => m.t + ph - (v / yMax) * ph;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${d.label}等級分布` }, host);

    const grid = el("g", { class: "grid" }, svg);
    for (let v = 0; v <= yMax; v += step) {
      const yy = y(v);
      if (v > 0) el("line", { x1: m.l, x2: W - m.r, y1: yy, y2: yy }, grid);
      el("text", { x: m.l - 6, y: yy + 4, "text-anchor": "end" }, svg).textContent = v;
    }
    el("line", { class: "baseline", x1: m.l, x2: W - m.r, y1: y(0), y2: y(0) }, svg);

    const band = pw / 10, bw = Math.min(36, band * 0.66);
    for (let lv = 1; lv <= 10; lv++) {
      const cx = m.l + band * (lv - 0.5), x = cx - bw / 2;
      el("text", { x: cx, y: H - 8, "text-anchor": "middle" }, svg).textContent = lv;
      const rest = all[lv] - inTop[lv];
      const fill = `fill:var(--d${lv})`;
      // Bottom (top-N) segment: square at the baseline, rounded only if it is the bar's end.
      if (inTop[lv]) bar(svg, x, y(inTop[lv]), bw, y(0) - y(inTop[lv]), fill, rest === 0);
      if (rest) {
        const top0 = y(all[lv]), gap = inTop[lv] ? 2 : 0;
        bar(svg, x, top0, bw, y(inTop[lv]) - top0 - gap, `${fill};opacity:0.3`, true);
      }
      if (all[lv]) el("text", { class: "bar-label", x: cx, y: y(all[lv]) - 5, "text-anchor": "middle" }, svg).textContent = all[lv];
      const hit = el("rect", { class: "hit", x: m.l + band * (lv - 1), y: m.t, width: band, height: ph }, svg);
      hit.addEventListener("mousemove", (e) => tip(e,
        `<b>${d.label} ${d.key === "difficulty" ? (lv < 10 ? `${lv}.0 ～ ${lv}.9` : "10") : `${lv}（含 ${lv}-、${lv}+）`}</b><br>AC ${all[lv]} 題，其中 ${inTop[lv]} 題在前 ${state.n}`));
      hit.addEventListener("mouseleave", hideTip);
    }
  }

  // A rect with 4px rounded top corners only (data end), flat at the baseline.
  function bar(svg, x, yTop, w, h, style, roundTop) {
    if (h <= 0) return;
    const r = roundTop ? Math.min(4, h, w / 2) : 0;
    const d = `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yTop + h} Z`;
    el("path", { d, style }, svg);
  }

  // Ranked curve of the top-N values in the selected dimension.
  function renderCurve(top) {
    const d = DIM[state.dim];
    $("#curve-title").textContent = `${d.label}前 ${state.n} 題`;
    const host = $("#curve-chart");
    host.innerHTML = "";
    const W = Math.max(280, host.clientWidth), H = 240;
    const m = { l: 28, r: 12, t: 18, b: 26 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${d.label}前 ${state.n} 題曲線` }, host);
    if (!top.length) {
      el("text", { x: W / 2, y: H / 2, "text-anchor": "middle" }, svg).textContent = "沒有已評分的 AC 題";
      return;
    }
    const vals = top.map((p) => score(p, d.key));
    const site = topBy(ALL_RATED, d.key).map((p) => score(p, d.key));
    const lo = Math.max(0, Math.floor(Math.min(...vals)) - 1), hi = 10;
    const x = (i) => m.l + (state.n === 1 ? pw / 2 : (i / (state.n - 1)) * pw);
    const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;

    const grid = el("g", { class: "grid" }, svg);
    for (let v = lo; v <= hi; v++) {
      if (v > lo) el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }, grid);
      el("text", { x: m.l - 6, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = v;
    }
    el("line", { class: "baseline", x1: m.l, x2: W - m.r, y1: y(lo), y2: y(lo) }, svg);
    for (const r of [1, ...[1, 2, 3, 4, 5].map((k) => (state.n / 5) * k)]) {
      el("text", { x: x(r - 1), y: H - 8, "text-anchor": "middle" }, svg).textContent = `${r}`;
    }

    const avg = mean(vals);
    el("line", { class: "avg-line", x1: m.l, x2: W - m.r, y1: y(avg), y2: y(avg) }, svg);
    el("text", { class: "avg-text", x: W - m.r, y: y(avg) - 5, "text-anchor": "end" }, svg).textContent = `平均 ${avg.toFixed(2)}`;

    el("path", { class: "site-curve", d: site.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ") }, svg);
    el("text", { class: "site-text", x: x(0) + 8, y: y(site[0]) + 4 }, svg).textContent = `全站前 ${state.n}（上限）`;
    el("path", { class: "curve", d: vals.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ") }, svg);
    const dots = vals.map((v, i) => el("circle", { class: "dot", cx: x(i), cy: y(v), r: 4, style: `fill:var(--d${levelIn(v, d.key)})` }, svg));

    // One hit layer: nearest rank to the pointer.
    const hit = el("rect", { class: "hit", x: m.l - 6, y: m.t, width: pw + 12, height: ph }, svg);
    let cur = -1;
    const pick = (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      return Math.max(0, Math.min(vals.length - 1, Math.round(((px - m.l) / pw) * (state.n - 1))));
    };
    hit.addEventListener("mousemove", (e) => {
      const i = pick(e);
      if (i !== cur) {
        if (cur >= 0) dots[cur].classList.remove("hl"), dots[cur].setAttribute("r", 4);
        dots[i].classList.add("hl"); dots[i].setAttribute("r", 6);
        cur = i;
      }
      const p = top[i];
      tip(e, `<span class="muted">第 ${i + 1} 名・#${p.id}</span><br><b>${esc(p.name)}</b><br>`
        + DIMS.map((k) => `${k.short} ${fmt(score(p, k.key), k.key)}`).join("　")
        + `<br><span class="muted">全站第 ${i + 1} 名：${fmt(site[i], d.key)}</span>`);
    });
    hit.addEventListener("mouseleave", () => {
      if (cur >= 0) dots[cur].classList.remove("hl"), dots[cur].setAttribute("r", 4);
      cur = -1; hideTip();
    });
    hit.addEventListener("click", (e) => window.open(top[pick(e)].url, "_blank", "noopener"));
  }

  function renderTable(top) {
    const d = DIM[state.dim];
    $("#table-meta").textContent = `依${d.label}排序的前 ${top.length} 題（點表頭切換）`;
    document.querySelectorAll("th[data-dim]").forEach((th) => th.classList.toggle("active", th.dataset.dim === state.dim));
    $("#rows").innerHTML = top.map((p, i) => `<tr class="row">
      <td class="num rank">${i + 1}</td>
      <td class="num id-cell">${p.id}</td>
      <td class="name-cell"><a class="name" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a></td>
      <td class="num">${badge(score(p, "difficulty"), "difficulty")}</td>
      <td class="num">${badge(score(p, "thinking"), "thinking")}</td>
      <td class="num">${badge(score(p, "implementation"), "implementation")}</td>
      <td class="num">${badge(score(p, "knowledge"), "knowledge")}</td>
    </tr>`).join("") || `<tr><td colspan="7" class="empty">沒有已評分的 AC 題</td></tr>`;
  }

  // ---------- classes ----------
  function classStatus(c, solved) {
    const done = c.problems.filter((id) => solved.has(id)).length;
    return { done, total: c.problems.length, passed: done >= c.need, all: done === c.problems.length };
  }

  function renderClasses() {
    const host = $("#tracks");
    if (!CLASSES) { host.innerHTML = `<p class="empty">無法讀取 classes.json</p>`; return; }
    const solved = new Set(state.user.solved), tried = new Set(state.user.tried);
    $("#class-note").textContent = `每個 class 是一組固定題目，解出至少 ${Math.round(CLASSES.threshold * 100)}% 即達成，`
      + `全部解完標 ★。各 class 獨立計算，不需先達成前一級。題單版本 ${CLASSES.generated}。`;
    host.innerHTML = CLASSES.tracks.map((t) => {
      const stats = t.classes.map((c) => classStatus(c, solved));
      const bestIdx = stats.map((s, i) => (s.passed ? i : -1)).filter((i) => i >= 0).pop();
      const best = bestIdx === undefined ? "尚未達成任何 class"
        : `最高達成 <span class="class-badge d${t.classes[bestIdx].color}">${esc(t.classes[bestIdx].name)}${stats[bestIdx].all ? " ★" : ""}</span>`;
      const rows = t.classes.map((c, i) => {
        const s = stats[i], key = `${t.key}:${c.level}`, open = openClasses.has(key);
        const state_ = s.all ? `<span class="cstate ok">★ 全解</span>`
          : s.passed ? `<span class="cstate ok">✓ 達成</span>`
          : `<span class="cstate">還差 ${c.need - s.done} 題</span>`;
        const probs = open ? `<div class="class-probs">${c.problems.map((id) => {
          const p = PROBLEMS.get(id) || { id, name: `#${id}`, url: `https://oj.ntucpc.org/problems/${id}` };
          const st = solved.has(id) ? "ac" : tried.has(id) ? "tried" : "todo";
          const mark = { ac: "✓", tried: "✗", todo: "" }[st];
          const sr = { ac: "已解", tried: "嘗試未過", todo: "未解" }[st];
          const note = c.notes && c.notes[id] ? `\n選入理由：${c.notes[id]}` : "";
          return `<a class="pb ${st}" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(sr + note)}">
            <span class="mark" aria-label="${sr}">${mark}</span><span class="pid">#${id}</span>
            <span class="pname">${esc(p.name)}</span>${typeof p.difficulty === "number" ? badge(p.difficulty, "difficulty") : ""}</a>`;
        }).join("")}</div>` : "";
        return `<li class="class-row${s.passed ? " passed" : ""}">
          <button type="button" class="class-head" data-key="${key}" aria-expanded="${open}">
            <span class="class-badge d${c.color}">${esc(c.name)}</span>
            <span class="crit">${esc(c.criteria)}${c.draft ? ` <span class="draft" title="尚未人工選題，題單之後會更換">初選</span>` : ""}</span>
            <span class="prog" title="刻線為門檻 ${c.need} 題">
              <i style="width:${(s.done / s.total) * 100}%"></i><b style="left:${(c.need / s.total) * 100}%"></b>
            </span>
            <span class="count">${s.done}／${s.total}</span>
            ${state_}
            <span class="chev" aria-hidden="true">${open ? "▾" : "▸"}</span>
          </button>${probs}
        </li>`;
      }).join("");
      return `<section class="card track">
        <div class="card-head track-head"><h3>${esc(t.name)}</h3><span class="card-hint">${esc(t.hint)}</span>
          <span class="track-best">${best}</span></div>
        <ol class="class-list">${rows}</ol>
      </section>`;
    }).join("");
  }

  function setView(view) {
    state.view = view === "class" ? "class" : "top";
    document.querySelectorAll("#view-tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    $("#panel-class").hidden = state.view !== "class";
    $("#panel-top").hidden = state.view !== "top";
    writeHash();
    if (state.view === "top") render();   // charts need a visible container to size themselves
  }

  // ---------- tooltip ----------
  function tip(e, html) {
    const t = $("#tip");
    t.innerHTML = html;
    t.hidden = false;
    const pad = 14, w = t.offsetWidth, h = t.offsetHeight;
    let left = e.clientX + pad, top = e.clientY + pad;
    if (left + w > innerWidth - 4) left = e.clientX - w - pad;
    if (top + h > innerHeight - 4) top = e.clientY - h - pad;
    t.style.left = `${left}px`;
    t.style.top = `${top}px`;
  }
  function hideTip() { $("#tip").hidden = true; }

  // ---------- events ----------
  function setDim(dim) {
    if (!DIM[dim] || dim === state.dim) return;
    state.dim = dim;
    render();
  }

  $("#query-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const uid = $("#uid").value.trim();
    $("#uid").value = uid;
    load(uid);
  });
  document.querySelectorAll("#n-seg button").forEach((b) => b.addEventListener("click", () => setN(+b.dataset.n)));
  function setN(n) {
    if (!N_CHOICES.includes(n)) return;
    state.n = n;
    document.querySelectorAll("#n-seg button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.n === n)));
    writeHash();
    render();
  }
  function writeHash() {
    if (!state.user) return;
    const q = new URLSearchParams({ u: state.user.id });
    if (state.n !== 50) q.set("n", state.n);
    if (state.view !== "top") q.set("v", state.view);
    history.replaceState(null, "", `#${q}`);
  }
  $("#half").addEventListener("change", (e) => { state.half = e.target.checked; render(); });
  $("#tiles").addEventListener("click", (e) => {
    const b = e.target.closest(".tile");
    if (b) setDim(b.dataset.dim);
  });
  document.querySelectorAll("th[data-dim]").forEach((th) => {
    th.style.cursor = "pointer";
    th.addEventListener("click", () => setDim(th.dataset.dim));
  });
  let resizeTimer;
  addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 120); });

  $("#view-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-view]");
    if (b) setView(b.dataset.view);
  });
  $("#tracks").addEventListener("click", (e) => {
    const b = e.target.closest(".class-head");
    if (!b) return;
    const key = b.dataset.key;
    if (openClasses.has(key)) openClasses.delete(key); else openClasses.add(key);
    renderClasses();
  });

  const hashParams = new URLSearchParams(location.hash.slice(1));
  setN(+hashParams.get("n") || 50);
  setView(hashParams.get("v") || "top");
  fetch("classes.json").then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((data) => { CLASSES = data; if (state.user) renderClasses(); });
  const initial = hashParams.get("u");
  if (API === "off") {
    $("#go").disabled = true;
    $("#status").className = "status error";
    $("#status").textContent = "查詢服務尚未開放。";
  } else if (initial) { $("#uid").value = initial; load(initial); }
})();
