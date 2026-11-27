(() => {
  "use strict";

  const DATA = window.RATING_DATA || {};
  const LIST = DATA.tagList || { categories: [], tags: [] };
  // Learning time per K level, from the K table in crawler/DIFFICULTY_GUIDE.md.
  const K_TIME = {
    1: "約 1 週", 2: "約 1 個月", 3: "約 3 個月", 4: "約 6 個月", 5: "約 1 年",
    6: "約 1.5 年", 7: "約 2 年", 8: "約 3 年", 9: "3 年以上", 10: "研究等級",
  };
  const kHint = (k) => (k === 0 ? "題型／主題，不代表知識門檻" : `新手${K_TIME[k] || ""}會學到`);

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

  const catIndex = new Map(LIST.categories.map((c, i) => [c, i]));
  const useCount = new Map();
  for (const p of DATA.problems || []) {
    for (const t of p.topics || []) useCount.set(t, (useCount.get(t) || 0) + 1);
  }
  const TAGS = LIST.tags.map((t, i) => ({
    ...t,
    order: i,
    count: useCount.get(t.name) || 0,
    haystack: [t.name, t.category, ...(t.aliases || []), t.note || ""].join("\n").toLowerCase(),
  }));
  const K_LEVELS = [...new Set(TAGS.map((t) => t.k))].sort((a, b) => a - b);

  // ---------- URL hash <-> state ----------
  const DEFAULTS = { q: "", k: "", group: "cat" };
  let state = { ...DEFAULTS };

  function readHash() {
    const s = { ...DEFAULTS };
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has("q")) s.q = params.get("q");
    const k = params.get("k");
    if (k !== null && k !== "" && K_LEVELS.includes(Number(k))) s.k = k;
    if (params.get("group") === "k") s.group = "k";
    return s;
  }

  function writeHash() {
    const params = new URLSearchParams();
    for (const key of Object.keys(DEFAULTS)) if (state[key] !== DEFAULTS[key]) params.set(key, state[key]);
    const hash = params.toString();
    history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
  }

  // ---------- filtering / grouping ----------
  function matches(t) {
    if (state.k !== "" && t.k !== Number(state.k)) return false;
    const q = state.q.trim().toLowerCase();
    if (q) for (const term of q.split(/\s+/)) if (!t.haystack.includes(term)) return false;
    return true;
  }

  function makeGroups(list) {
    if (state.group === "k") {
      return K_LEVELS.map((k) => ({
        id: `k${k}`,
        title: `K ${k}`,
        hint: kHint(k),
        items: list.filter((t) => t.k === k)
          .sort((a, b) => catIndex.get(a.category) - catIndex.get(b.category) || a.order - b.order),
      }));
    }
    return LIST.categories.map((c, i) => ({
      id: `c${i}`,
      title: c,
      hint: "",
      items: list.filter((t) => t.category === c),
    }));
  }

  // ---------- rendering ----------
  function rowHtml(t) {
    const aliases = (t.aliases || []).length
      ? `<div class="aliases">別名：${t.aliases.map(esc).join("、")}</div>` : "";
    const cat = state.group === "k" ? `<div class="tag-cat">${esc(t.category)}</div>` : "";
    const badge = `<span class="badge ${t.k ? `d${t.k}` : "none"}" title="${esc(kHint(t.k))}">${t.k}</span>`;
    // Tags in use link to the problem list filtered by that tag.
    const href = `index.html#${new URLSearchParams({ topic: t.name })}`;
    const name = t.count
      ? `<a class="tag-name" href="${esc(href)}" title="看用到這個標籤的題目">${esc(t.name)}</a>`
      : `<span class="tag-name">${esc(t.name)}</span>`;
    const count = t.count ? `<a href="${esc(href)}">${t.count}</a>` : "—";
    return `<tr>
      <td class="tag-cell">${name}${cat}</td>
      <td class="num">${badge}</td>
      <td class="note-cell">${esc(t.note || "")}${aliases}</td>
      <td class="num count-cell">${count}</td>
    </tr>`;
  }

  function render() {
    syncControls();
    writeHash();
    const list = TAGS.filter(matches);
    const groups = makeGroups(list).filter((g) => g.items.length);

    $("#meta").textContent = list.length === TAGS.length
      ? `共 ${TAGS.length} 個標籤`
      : `符合 ${list.length} / ${TAGS.length} 個標籤`;

    $("#jump").innerHTML = groups.map((g) =>
      `<button type="button" class="chip" data-target="g-${g.id}">${esc(g.title)}（${g.items.length}）</button>`).join("");

    if (!groups.length) {
      $("#groups").innerHTML = `<section class="table-card"><div class="empty">沒有符合條件的標籤</div></section>`;
      return;
    }
    $("#groups").innerHTML = groups.map((g) => `
      <section class="table-card group" id="g-${g.id}">
        <div class="group-head">
          <h2>${esc(g.title)}</h2>
          ${g.hint ? `<span class="group-hint">${esc(g.hint)}</span>` : ""}
          <span class="group-count">${g.items.length} 個</span>
        </div>
        <div class="table-wrap">
          <table class="tag-table">
            <thead><tr>
              <th>標籤</th>
              <th class="num" title="知識門檻">K</th>
              <th>說明</th>
              <th class="num" title="已評分題目中用到這個標籤的題數">題數</th>
            </tr></thead>
            <tbody>${g.items.map(rowHtml).join("")}</tbody>
          </table>
        </div>
      </section>`).join("");
  }

  function syncControls() {
    const q = $("#f-q");
    if (document.activeElement !== q) q.value = state.q;
    $("#f-k").value = state.k;
    for (const b of document.querySelectorAll("[data-group]")) {
      b.setAttribute("aria-pressed", String(b.dataset.group === state.group));
    }
  }

  function update(patch) {
    Object.assign(state, patch);
    render();
  }

  // ---------- init ----------
  $("#subtitle").textContent =
    `${LIST.categories.length} 個分類、${TAGS.length} 個標籤 · K 是剛入門的新手大約要學多久才會用到；K 0 是題型或主題`;
  $("#f-k").innerHTML = `<option value="">全部</option>` + K_LEVELS.map((k) =>
    `<option value="${k}">${k}（${k === 0 ? "題型／主題" : K_TIME[k]}）</option>`).join("");

  $("#f-q").addEventListener("input", (e) => update({ q: e.target.value }));
  $("#f-k").addEventListener("change", (e) => update({ k: e.target.value }));
  for (const b of document.querySelectorAll("[data-group]")) {
    b.addEventListener("click", () => update({ group: b.dataset.group }));
  }
  $("#jump").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-target]");
    if (chip) document.getElementById(chip.dataset.target)?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  state = readHash();
  window.addEventListener("hashchange", () => { state = readHash(); render(); });
  render();
})();
