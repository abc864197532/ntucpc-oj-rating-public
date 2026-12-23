(() => {
  "use strict";

  const DATA = window.RATING_DATA;
  const ROWS = DATA.problems.map((p) => ({
    ...p,
    rated: typeof p.difficulty === "number",
    haystack: [
      p.name,
      (p.topics || []).join(" "),
      p.brief || "",
      (p.steps || []).map((s) => s[0]).join(" "),
      p.skipped || "",
      (p.tags || []).join(" "),
    ].join("\n").toLowerCase(),
  }));
  const N_RATED = ROWS.filter((r) => r.rated).length;
  // Rating tags (data/tag.json) that at least one problem uses.
  const TOPIC_COUNT = new Map();
  for (const r of ROWS) for (const t of r.topics || []) TOPIC_COUNT.set(t, (TOPIC_COUNT.get(t) || 0) + 1);

  const RANGE_KEYS = { d: "difficulty", t: "thinking", i: "implementation", k: "knowledge" };
  const DEFAULTS = {
    q: "", tag: "", topic: "", status: "rated",
    d: [1, 10], t: [1, 10], i: [1, 10], k: [1, 10],
    sort: "id", dir: "asc", half: true,
  };
  const NUMERIC_SORT = new Set(["difficulty", "thinking", "implementation", "knowledge"]);
  const COLS = 7;

  let state = structuredClone(DEFAULTS);
  const expanded = new Set();

  // Techniques and reasons are spoilers: hidden unless revealed per row or globally.
  const revealed = new Set();
  let showAllTech = false;
  try { showAllTech = localStorage.getItem("showTech") === "1"; } catch { /* storage unavailable */ }

  // 半級規則: rows with `half` (see site/build_data.py) show those scores while the toggle is on.
  const score = (r, field) => (state.half && r.half ? r.half[field] : r[field]);
  const N_HALF = ROWS.filter((r) => r.half).length;

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

  // ---------- URL hash <-> state ----------
  function readHash() {
    const s = structuredClone(DEFAULTS);
    const params = new URLSearchParams(location.hash.slice(1));
    for (const key of ["q", "tag"]) if (params.has(key)) s[key] = params.get(key);
    if (TOPIC_COUNT.has(params.get("topic"))) s.topic = params.get("topic");
    if (["rated", "all", "skipped"].includes(params.get("status"))) s.status = params.get("status");
    for (const key of Object.keys(RANGE_KEYS)) {
      const m = /^(\d+)-(\d+)$/.exec(params.get(key) || "");
      if (m) s[key] = normRange(+m[1], +m[2]);
    }
    const sort = params.get("sort");
    if (sort === "id" || sort === "name" || NUMERIC_SORT.has(sort)) s.sort = sort;
    if (params.get("dir") === "desc") s.dir = "desc";
    if (params.get("half") === "0") s.half = false;
    else if (params.get("half") === "1") s.half = true;
    return s;
  }

  function writeHash() {
    const params = new URLSearchParams();
    for (const key of ["q", "tag", "topic", "status", "sort", "dir"]) {
      if (state[key] !== DEFAULTS[key]) params.set(key, state[key]);
    }
    if (!state.half) params.set("half", "0");
    for (const key of Object.keys(RANGE_KEYS)) {
      if (!isFullRange(state[key])) params.set(key, state[key].join("-"));
    }
    const hash = params.toString();
    history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
  }

  function normRange(a, b) {
    a = Math.min(10, Math.max(1, a));
    b = Math.min(10, Math.max(1, b));
    return a <= b ? [a, b] : [b, a];
  }
  const isFullRange = (r) => r[0] === 1 && r[1] === 10;

  // ---------- filtering ----------
  function matches(row) {
    if (state.status === "rated" && !row.rated) return false;
    if (state.status === "skipped" && row.rated) return false;

    for (const [key, field] of Object.entries(RANGE_KEYS)) {
      const r = state[key];
      if (isFullRange(r)) continue;
      if (!row.rated) return false;
      // The total has one decimal; a range a–b covers a.0 through b.9.
      const v = Math.floor(score(row, field));
      if (v < r[0] || v > r[1]) return false;
    }

    if (state.tag && !row.tags.includes(state.tag)) return false;

    if (state.topic && !(row.topics || []).includes(state.topic)) return false;

    const q = state.q.trim().toLowerCase();
    if (q) {
      const idMatch = /^#?(\d+)$/.exec(q);
      if (idMatch) {
        if (row.id !== +idMatch[1]) return false;
      } else {
        for (const term of q.split(/\s+/)) if (!row.haystack.includes(term)) return false;
      }
    }
    return true;
  }

  function sortRows(rows) {
    const { sort, dir } = state;
    const sign = dir === "asc" ? 1 : -1;
    return rows.slice().sort((a, b) => {
      if (sort === "name") return sign * a.name.localeCompare(b.name, "zh-Hant") || a.id - b.id;
      if (sort === "id") return sign * (a.id - b.id);
      const va = score(a, sort), vb = score(b, sort);
      const na = va == null, nb = vb == null;
      if (na || nb) return na === nb ? a.id - b.id : na ? 1 : -1; // missing values always last
      return sign * (va - vb) || a.id - b.id;
    });
  }

  // ---------- controls ----------
  function buildControls() {
    const tagCount = new Map();
    for (const r of ROWS) for (const t of r.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    const tagSel = $("#f-tag");
    tagSel.innerHTML = `<option value="">全部來源</option>` +
      [...tagCount.keys()].sort().map((t) => `<option value="${esc(t)}">${esc(t)}（${tagCount.get(t)}）</option>`).join("");

    // Tag dropdown grouped by the categories of data/tag.json; tags no problem uses are left out.
    const list = DATA.tagList || { categories: [], tags: [] };
    const known = new Set(list.tags.map((t) => t.name));
    const topicOption = (t) => `<option value="${esc(t)}">${esc(t)}（${TOPIC_COUNT.get(t)}）</option>`;
    const groups = list.categories.map((c) => {
      const items = list.tags.filter((t) => t.category === c && TOPIC_COUNT.has(t.name));
      return items.length ? `<optgroup label="${esc(c)}">${items.map((t) => topicOption(t.name)).join("")}</optgroup>` : "";
    });
    const unknown = [...TOPIC_COUNT.keys()].filter((t) => !known.has(t)).sort();
    if (unknown.length) groups.push(`<optgroup label="其他">${unknown.map(topicOption).join("")}</optgroup>`);
    $("#f-topic").innerHTML = `<option value="">全部標籤</option>` + groups.join("");

    const opts = Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    for (const el of document.querySelectorAll(".field.range")) {
      const key = el.dataset.key;
      const label = el.querySelector("span").textContent;
      el.insertAdjacentHTML("beforeend",
        `<div class="pair">
           <select data-key="${key}" data-end="0" aria-label="${esc(label)} 最小值">${opts}</select>
           <span>–</span>
           <select data-key="${key}" data-end="1" aria-label="${esc(label)} 最大值">${opts}</select>
         </div>`);
    }

    $("#f-q").addEventListener("input", (e) => update({ q: e.target.value }));
    $("#f-topic").addEventListener("change", (e) => update({ topic: e.target.value }));
    $("#f-tag").addEventListener("change", (e) => update({ tag: e.target.value }));
    $("#f-status").addEventListener("change", (e) => update({ status: e.target.value }));
    $("#f-half").addEventListener("change", (e) => update({ half: e.target.checked }));
    document.querySelector(".filters").addEventListener("change", (e) => {
      const sel = e.target.closest("select[data-key]");
      if (!sel) return;
      const key = sel.dataset.key;
      const r = state[key].slice();
      r[+sel.dataset.end] = +sel.value;
      // Keep min <= max by moving the other end along.
      if (r[0] > r[1]) r[sel.dataset.end === "0" ? 1 : 0] = +sel.value;
      update({ [key]: r });
    });
    $("#f-reset").addEventListener("click", () => {
      state = { ...structuredClone(DEFAULTS), sort: state.sort, dir: state.dir, half: state.half };
      render();
    });

    $("#tech-toggle").addEventListener("click", () => {
      showAllTech = !showAllTech;
      revealed.clear();
      try { localStorage.setItem("showTech", showAllTech ? "1" : "0"); } catch { /* storage unavailable */ }
      syncControls();
      renderTable();
    });

    document.querySelector("#table thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const key = th.dataset.sort;
      if (state.sort === key) update({ dir: state.dir === "asc" ? "desc" : "asc" });
      else update({ sort: key, dir: NUMERIC_SORT.has(key) ? "desc" : "asc" });
    });

    $("#tbody").addEventListener("click", (e) => {
      const spoiler = e.target.closest(".spoiler");
      if (spoiler) {
        revealed.add(+spoiler.dataset.reveal);
        renderTable();
        return;
      }
      const chip = e.target.closest(".chip");
      if (chip) {
        if (chip.dataset.tag != null) update({ tag: state.tag === chip.dataset.tag ? "" : chip.dataset.tag });
        if (chip.dataset.topic != null) update({ topic: state.topic === chip.dataset.topic ? "" : chip.dataset.topic });
        return;
      }
      if (e.target.closest("a")) return;
      const tr = e.target.closest("tr.row");
      if (!tr) return;
      const id = +tr.dataset.id;
      expanded.has(id) ? expanded.delete(id) : expanded.add(id);
      renderTable();
    });
  }

  function syncControls() {
    const setIfIdle = (el, v) => { if (document.activeElement !== el) el.value = v; };
    setIfIdle($("#f-q"), state.q);
    $("#f-topic").value = state.topic;
    $("#f-tag").value = state.tag;
    $("#f-status").value = state.status;
    $("#f-half").checked = state.half;
    for (const sel of document.querySelectorAll("select[data-key]")) {
      sel.value = state[sel.dataset.key][+sel.dataset.end];
    }
    for (const th of document.querySelectorAll("th[data-sort]")) {
      if (th.dataset.sort === state.sort) th.setAttribute("aria-sort", state.dir === "asc" ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    }
    const toggle = $("#tech-toggle");
    toggle.textContent = showAllTech ? "全部隱藏" : "全部顯示";
    toggle.setAttribute("aria-pressed", String(showAllTech));
  }

  function update(patch) {
    Object.assign(state, patch);
    render();
  }

  // ---------- rendering ----------
  let filtered = [];

  function render() {
    filtered = sortRows(ROWS.filter(matches));
    syncControls();
    writeHash();
    renderTable();
  }

  function renderTable() {
    const nRated = filtered.filter((r) => r.rated).length;
    $("#table-meta").textContent =
      `顯示 ${filtered.length} 題（已評分 ${nRated}、跳過 ${filtered.length - nRated}）· 點一列可展開題敘與評分細節` +
      (state.half ? ` · 半級規則開啟：${N_HALF} 題的不確定分項改用三分位（4+＝4⅓、5-＝4⅔，介於 4 和 5、分別偏 4／偏 5）` : "");

    if (!filtered.length) {
      $("#tbody").innerHTML = `<tr><td colspan="${COLS}" class="empty">沒有符合條件的題目</td></tr>`;
      return;
    }

    const html = [];
    for (const r of filtered) {
      const open = expanded.has(r.id);
      const visible = showAllTech || revealed.has(r.id);
      const spoiler = (label) =>
        `<button type="button" class="spoiler" data-reveal="${r.id}" aria-label="顯示第 ${r.id} 題的標籤與評分細節">${label}</button>`;
      const tags = r.tags.map((t) =>
        `<button type="button" class="chip${state.tag === t ? " on" : ""}" data-tag="${esc(t)}">${esc(t)}</button>`).join("");
      let techCell = "";
      if (r.rated) {
        techCell = visible
          ? `<div class="tags">${(r.topics || []).map((t) =>
              `<button type="button" class="chip${state.topic === t ? " on" : ""}" data-topic="${esc(t)}">${esc(t)}</button>`).join("")}</div>`
          : spoiler("顯示");
      }
      // T / I / K use the same 1-10 colors as the total, as smaller badges.
      // A half point (an uncertain item between n and n+1) is shown as "n+" (leaning n) or "(n+1)-" (leaning n+1).
      const sub = (field) => {
        if (!r.rated) return "";
        const v = score(r, field);
        if (Number.isInteger(v)) return `<span class="badge sm d${v}">${v}</span>`;
        const base = r[field];
        return `<span class="badge sm d${base}">${v > base ? `${base}+` : `${base}-`}</span>`;
      };
      const half = state.half && r.half;
      const d = r.rated ? score(r, "difficulty") : null;
      html.push(
        `<tr class="row${r.rated ? "" : " skipped"}${open ? " open" : ""}" data-id="${r.id}" aria-expanded="${open}">
          <td class="num id-cell">${r.id}</td>
          <td class="name-cell">
            <a class="name" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.name)}</a>
            <div class="tags">${tags}</div>
          </td>
          <td class="num">${r.rated
            ? `<span class="badge d${Math.floor(d)}">${d.toFixed(1).replace(/(\.\d)$/, '<span class="dec">$1</span>')}</span>`
            : `<span class="badge none" title="${esc(r.skipped)}">跳過</span>`}</td>
          <td class="num sub-score">${sub("thinking")}</td>
          <td class="num sub-score">${sub("implementation")}</td>
          <td class="num sub-score">${sub("knowledge")}</td>
          <td class="tech-cell">${techCell}</td>
        </tr>`);
      if (open) {
        const stepClass = (lvl) => {
          if (lvl.startsWith("顯然") || lvl.startsWith("套路")) return "lv-0";
          if (lvl.startsWith("輕微")) return "lv-1";
          if (lvl.startsWith("不顯然")) return "lv-2";
          if (lvl.startsWith("較難")) return "lv-3";
          if (lvl.startsWith("困難")) return "lv-4";
          if (lvl.startsWith("極難")) return "lv-5";
          return "lv-0";
        };
        const renderSteps = (steps) => `<ol class="step-list">${steps.map(([text, lvl, nat]) => {
          const detail = nat
            ? `<div class="step-nat">${nat.split("；").map((seg) => `<div>${esc(seg.trim())}</div>`).join("")}</div>`
            : "";
          return `<li><div class="step-head"><span class="step-lv ${stepClass(lvl)}">${esc(lvl)}</span><span class="step-text">${esc(text)}</span></div>${detail}</li>`;
        }).join("")}</ol>`;
        const renderImpl = (info) => {
          const parts = [`實質約 ${info.lines} 行（行數基準 I${info.base}${info.pure ? "，純樣板 −1 級" : ""}）`];
          const rc = info.riskCount || 0;
          const bump = rc >= 5 ? "（+2 級）" : rc >= 3 ? "（+1 級）" : "";
          parts.push(`風險 ${rc} 項${bump}`);
          if (info.search) parts.push("搜尋代構造重試（+1 級）");
          const list = info.risks && info.risks.length
            ? `<ul class="impl-risks">${info.risks.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
            : "";
          return `<p class="impl-meta">${esc(parts.join(" · "))}</p>${list}`;
        };
        let reason = "";
        if (!r.rated) {
          reason = `<div><h4>跳過原因</h4><p>${esc(r.skipped)}</p></div>`;
        } else if (visible) {
          if (r.steps && r.steps.length) {
            reason += `<div><h4>思維步驟（T${r.thinking}）</h4>${renderSteps(r.steps)}</div>`;
          }
          if (r.implInfo) {
            reason += `<div><h4>實作難度（I${r.implementation}）</h4>${renderImpl(r.implInfo)}</div>`;
          }
          if (!reason) {
            reason = `<div><h4>評分細節</h4><p>（無步驟紀錄）</p></div>`;
          }
        } else {
          reason = `<div><h4>評分細節</h4><p>${spoiler("顯示思維步驟與實作難度（含解法）")}</p></div>`;
        }
        if (half) {
          reason += visible
            ? `<div><h4>不確定的分項</h4><ul class="unc">${r.half.uncertain.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>`
            : `<div><h4>不確定的分項</h4><p>${spoiler("顯示原因（含解法）")}</p></div>`;
        }
        html.push(
          `<tr class="detail"><td colspan="${COLS}"><div class="detail-grid">
            <div><h4>簡易題敘</h4><p>${esc(r.brief) || "（無）"}</p></div>
            ${reason}
            <div class="detail-stats"><a href="${esc(r.url)}" target="_blank" rel="noopener">在 OJ 開啟</a></div>
          </div></td></tr>`);
      }
    }
    $("#tbody").innerHTML = html.join("");
  }

  // ---------- init ----------
  const ranges = DATA.ranges || [];
  $("#subtitle").textContent =
    `${ranges.length ? `第 ${ranges.join("、")} 題 · ` : ""}已評分 ${N_RATED} 題、跳過 ${ROWS.length - N_RATED} 題`;

  buildControls();
  state = readHash();
  window.addEventListener("hashchange", () => { state = readHash(); render(); });
  render();
})();
