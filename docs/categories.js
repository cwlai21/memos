// ---- Categories: colored edge + icon per memo, derived from its tags ----
// Uses globals from common.js and app.js (db, state, $, toast, setFilter, ...).

// Recap-summary areas a category can be pinned to ('' = let Claude decide per memo).
const RECAP_AREAS = ['Sports', 'Work', 'Language learning', 'Others'];
const ICON_PRESETS = ['🎾', '📚', '💼', '💡', '🏃', '🍳', '✈️', '🎵', '💰', '❤️', '🏠', '📝', '🎯', '🧘', '🛒', '📷'];
// Icon guesses for "Create from my tags" (matched against the lower-cased tag).
const ICON_GUESSES = [
  [/tennis|網球/, '🎾'], [/nba|basketball|籃球/, '🏀'], [/football|soccer|足球/, '⚽'], [/baseball|棒球/, '⚾'],
  [/badminton|羽球|羽毛球/, '🏸'], [/run|跑步|gym|fitness|workout|健身|運動|sport/, '🏃'], [/read|book|讀書|閱讀|書/, '📚'],
  [/work|job|工作|office/, '💼'], [/idea|想法|靈感/, '💡'], [/food|cook|recipe|食|煮|餐/, '🍳'], [/travel|trip|旅/, '✈️'],
  [/music|song|音樂/, '🎵'], [/money|finance|invest|錢|理財|投資/, '💰'], [/health|醫|健康/, '❤️'], [/home|家/, '🏠'],
  [/shop|buy|購物|買/, '🛒'], [/photo|照片|攝影/, '📷'], [/movie|film|電影/, '🎬'], [/game|遊戲/, '🎮'],
  [/study|learn|學|english|日文|japanese|french|language/, '🎓'], [/todo|task|待辦/, '✅'], [/misc|other|雜|其他/, '📝'],
];
const guessIcon = tag => (ICON_GUESSES.find(([re]) => re.test(tag.toLowerCase())) || [null, '🏷️'])[1];

// Likely category for an unsorted tag: one of the category's tags (or its name)
// appears inside the tag, or vice versa, e.g. #FlexTennis -> Tennis.
function suggestCategory(tag, cats = state.cats) {
  const t = tag.toLowerCase();
  const hit = k => { k = k.toLowerCase(); return k.length >= 2 && (t.includes(k) || (t.length >= 3 && k.includes(t))); };
  return cats.find(c => c.tags.some(hit) || hit(c.name)) || null;
}

function assignControls(tag) {
  const sug = suggestCategory(tag);
  return `<span class="assign">
    ${sug ? `<button class="assign-sug" data-assign-tag="${escapeHtml(tag)}" data-assign-cat="${sug.id}" title="Add to ${escapeHtml(sug.name)}"
        style="--cat: var(--cat-${sug.color})">＋${escapeHtml(sug.icon || sug.name)}</button>` : ''}
    <select class="assign-sel" data-assign-tag="${escapeHtml(tag)}" aria-label="Add #${escapeHtml(tag)} to a category">
      <option value="">${sug ? '⋯' : '＋'}</option>
      ${state.cats.map(c => `<option value="${c.id}">${escapeHtml(c.icon || '')} ${escapeHtml(c.name)}</option>`).join('')}
    </select>
  </span>`;
}

function applyCats() {
  state.cats = expandCategories(state.catDefs, state.tagRows);
}

async function saveCatList(cats, msg) {
  const { data, error } = await db.auth.updateUser({ data: { categories: cats } });
  if (error) { toast(error.message, true); return false; }
  state.catDefs = data.user.user_metadata.categories || [];
  applyCats();
  if (state.cat && !state.cats.some(c => c.id === state.cat)) state.cat = null;
  refresh();
  if (msg) toast(msg);
  return true;
}

function assignTag(tag, catId) {
  const cat = state.catDefs.find(c => c.id === catId);
  if (!cat) return;
  saveCatList(state.catDefs.map(c => (c.id === catId ? { ...c, tags: [...c.tags, tag] } : c)), `#${tag} → ${cat.icon || ''} ${cat.name}`);
}

let catStatRows = [];   // last stats rows, for per-category counts
let catDraft = [];      // working copy while the dialog is open
let lastTagInput = null;

const catClass = cat => (cat ? 'has-cat' : '');
const catStyle = cat => (cat ? `style="--cat: var(--cat-${cat.color})"` : '');
const catBadge = cat => (cat ? `<span class="cat-badge">${escapeHtml(cat.icon || '•')} ${escapeHtml(cat.name)}</span>` : '');

// Tint #tags inside rendered memos: inside a categorized memo every tag takes
// the memo's color; elsewhere a tag takes its own category's color.
function decorateTags(root, cats = state.cats) {
  root.querySelectorAll('.tag').forEach(el => {
    if (el.closest('.memo.has-cat')) return;   // inherits --cat from the card
    const cat = categoryForTag(el.dataset.tag, cats);
    if (cat) el.style.setProperty('--cat', `var(--cat-${cat.color})`);
  });
}

function renderCategories(rows) {
  if (rows) catStatRows = rows;
  const counts = {};
  for (const r of catStatRows) {
    const cat = categoryFor(r.tags, state.cats);
    if (cat) counts[cat.id] = (counts[cat.id] || 0) + 1;
  }
  const tagCounts = state.tagCounts || {};
  $('cat-list').innerHTML = state.cats.length
    ? state.cats.map(c => {
        // The tag named like the category is the category itself, so only list its sub-tags.
        const tags = state.allTags.filter(t => categoryForTag(t, state.cats) === c && t.toLowerCase() !== nameTag(c));
        return `<li style="--cat: var(--cat-${c.color})">
        <button class="tag-btn cat-btn ${state.cat === c.id ? 'active' : ''}" data-cat="${c.id}">
          <span><span class="cat-icon">${escapeHtml(c.icon || '•')}</span>${escapeHtml(c.name)}</span><span class="count">${counts[c.id] || 0}</span></button>
        ${tags.length ? `<ul class="sub-tags">${tags.map(t => `<li><button class="tag-btn sub-tag ${state.tag === t ? 'active' : ''}" data-tag="${escapeHtml(t)}">
          <span class="sub-chip">#${escapeHtml(t)}</span><span class="count">${tagCounts[t] || 0}</span></button></li>`).join('')}</ul>` : ''}
      </li>`;
      }).join('')
    : `<li class="muted small">Group tags into colored categories${state.allTags.length
        ? ` <button id="cat-autocreate" class="link-btn small accent-text">✨ Create from my tags</button>` : ''}</li>`;
}

function updateComposeCategory() {
  const cat = categoryFor(extractTags($('compose-text').value), state.cats);
  const el = $('compose-cat');
  el.innerHTML = cat ? catBadge(cat) : '';
  el.style.cssText = cat ? `--cat: var(--cat-${cat.color})` : '';
  $('composer').classList.toggle('has-cat', !!cat);
  if (cat) $('composer').style.setProperty('--cat', `var(--cat-${cat.color})`);
}

// ---- Manage dialog ----
function renderCatRows() {
  const used = new Set([...catDraft, ...state.cats.map(c => ({ tags: c.learned || [] }))]
    .flatMap(c => c.tags.map(t => t.toLowerCase())));
  const free = state.allTags.filter(t => !used.has(t.toLowerCase()));
  const suggested = free.map(t => [t, suggestCategory(t, catDraft)]).filter(([, c]) => c);
  const rest = free.filter(t => !suggested.some(([s]) => s === t));
  $('cat-suggest').innerHTML =
    (suggested.length ? `<div class="sug-line"><span class="muted small">Suggested:</span> ` + suggested.map(([t, c]) =>
      `<button type="button" class="chip" data-add-tag="${escapeHtml(t)}" data-to="${catDraft.indexOf(c)}" style="--cat: var(--cat-${c.color})">＋#${escapeHtml(t)} → ${escapeHtml(c.icon || '')} ${escapeHtml(c.name || '…')}</button>`).join('') + '</div>' : '') +
    (rest.length ? `<div class="sug-line"><span class="muted small">Unsorted tags (tap to add to the row you're editing):</span> ` +
      rest.map(t => `<button type="button" class="chip" data-add-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`).join('') + '</div>' : '');
  $('cat-rows').innerHTML = catDraft.length ? catDraft.map((c, i) => `
    <div class="cat-row" data-idx="${i}" style="--cat: var(--cat-${c.color})">
      <div class="cat-row-top">
        <input class="cat-icon-in" value="${escapeHtml(c.icon)}" aria-label="Icon" maxlength="8" />
        <input class="cat-name-in" value="${escapeHtml(c.name)}" placeholder="Category name" aria-label="Name" />
        <button type="button" class="icon-btn" data-move="-1" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="icon-btn" data-move="1" aria-label="Move down" ${i === catDraft.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="icon-btn danger-text" data-remove aria-label="Delete category">✕</button>
      </div>
      <div class="swatches">${Object.keys(CAT_COLORS).map(k => `
        <button type="button" class="swatch ${c.color === k ? 'on' : ''}" data-color="${k}" style="--sw: var(--cat-${k})" aria-label="${k}"></button>`).join('')}
      </div>
      <div class="icon-picks">${ICON_PRESETS.map(ic => `<button type="button" data-icon="${ic}">${ic}</button>`).join('')}</div>
      <label class="cat-area small">Recap area
        <select class="cat-area-in" aria-label="Recap area">
          <option value="" ${!c.area ? 'selected' : ''}>Auto (Claude decides)</option>
          ${RECAP_AREAS.map(a => `<option value="${a}" ${c.area === a ? 'selected' : ''}>${a}</option>`).join('')}
        </select>
      </label>
      <input class="cat-tags-in" value="${escapeHtml(c.tags.join(' '))}" placeholder="Other tags (optional; #${escapeHtml(c.name.replace(/\s+/g, '') || 'name')} already counts)" aria-label="Tags" />
      ${learnedHint(c)}
    </div>`).join('') : '<p class="muted small">No categories yet.</p>';
}

function learnedHint(c) {
  const learned = state.cats.find(x => x.id === c.id)?.learned || [];
  return learned.length
    ? `<div class="muted small">Also from your memos: ${learned.map(t => `#${escapeHtml(t)}`).join(' ')}</div>` : '';
}

function openCatDialog() {
  catDraft = state.catDefs.map(c => ({ ...c, origName: c.name, tags: c.tags.filter(t => t.toLowerCase() !== nameTag(c)) }));
  renderCatRows();
  closeSidebar();
  $('cat-dialog').showModal();
}

async function saveCategories() {
  const cats = catDraft
    .map(({ id, name, icon, color, tags, origName, area }) => {
      name = name.trim();
      tags = parseTagList(tags.join(' '));
      // Renamed? Keep the old name as an alias so memos tagged with it stay in the category.
      if (origName && nameTag({ name: origName }) !== nameTag({ name })) tags.push(origName.replace(/\s+/g, ''));
      return { id, name, icon: icon.trim(), color, tags: tags.filter(t => t.toLowerCase() !== nameTag({ name })),
        ...(RECAP_AREAS.includes(area) ? { area } : {}) };
    })
    .filter(c => c.name);
  const btn = $('cat-save');
  btn.disabled = true;
  const ok = await saveCatList(cats, 'Categories saved');
  btn.disabled = false;
  if (ok) $('cat-dialog').close();
}

function wireCategories() {
  // Keep focus in the icon field so the preset row (shown while it's focused) stays open on tap.
  $('cat-rows').addEventListener('mousedown', e => { if (e.target.closest('[data-icon]')) e.preventDefault(); });
  $('cat-manage').addEventListener('click', openCatDialog);
  $('cat-list').addEventListener('click', e => {
    if (e.target.id === 'cat-autocreate') {
      // One category per tag, then open the editor so names/colors can be adjusted before saving.
      const colors = Object.keys(CAT_COLORS);
      catDraft = state.allTags.map((t, i) => ({
        id: crypto.randomUUID(), name: t, icon: guessIcon(t), color: colors[i % colors.length], tags: [],
      }));
      renderCatRows();
      closeSidebar();
      $('cat-dialog').showModal();
      return;
    }
    const t = e.target.closest('[data-tag]');
    if (t) { setFilter({ tag: state.tag === t.dataset.tag ? null : t.dataset.tag, cat: null }); return; }
    const b = e.target.closest('[data-cat]');
    if (b) setFilter({ cat: state.cat === b.dataset.cat ? null : b.dataset.cat, tag: null });
  });
  $('tag-list').addEventListener('click', e => {
    const b = e.target.closest('.assign-sug');
    if (b) assignTag(b.dataset.assignTag, b.dataset.assignCat);
  });
  $('tag-list').addEventListener('change', e => {
    if (e.target.classList.contains('assign-sel') && e.target.value) assignTag(e.target.dataset.assignTag, e.target.value);
  });

  $('cat-add').addEventListener('click', () => {
    const color = Object.keys(CAT_COLORS)[catDraft.length % Object.keys(CAT_COLORS).length];
    catDraft.push({ id: crypto.randomUUID(), name: '', icon: ICON_PRESETS[catDraft.length % ICON_PRESETS.length], color, tags: [] });
    renderCatRows();
    $('cat-rows').querySelector('.cat-row:last-child .cat-name-in')?.focus();
  });

  const rows = $('cat-rows');
  rows.addEventListener('input', e => {
    const row = e.target.closest('.cat-row');
    if (!row) return;
    const c = catDraft[+row.dataset.idx];
    if (e.target.classList.contains('cat-name-in')) c.name = e.target.value;
    if (e.target.classList.contains('cat-icon-in')) c.icon = e.target.value;
    if (e.target.classList.contains('cat-tags-in')) c.tags = parseTagList(e.target.value);
    if (e.target.classList.contains('cat-area-in')) c.area = e.target.value;
  });
  // Refresh the unassigned-tag suggestions once a tags field is left.
  rows.addEventListener('change', e => {
    if (e.target.classList.contains('cat-area-in')) catDraft[+e.target.closest('.cat-row').dataset.idx].area = e.target.value;
    if (e.target.classList.contains('cat-tags-in')) renderCatRows();
  });
  rows.addEventListener('focusin', e => {
    if (e.target.classList.contains('cat-tags-in')) lastTagInput = +e.target.closest('.cat-row').dataset.idx;
  });
  rows.addEventListener('click', e => {
    const row = e.target.closest('.cat-row');
    if (!row) return;
    const i = +row.dataset.idx;
    const ic = e.target.closest('[data-icon]');
    if (ic) { catDraft[i].icon = ic.dataset.icon; row.querySelector('.cat-icon-in').value = ic.dataset.icon; return; }
    const sw = e.target.closest('[data-color]');
    const mv = e.target.closest('[data-move]');
    if (sw) catDraft[i].color = sw.dataset.color;
    else if (mv) {
      const j = i + +mv.dataset.move;
      [catDraft[i], catDraft[j]] = [catDraft[j], catDraft[i]];
    } else if (e.target.closest('[data-remove]')) catDraft.splice(i, 1);
    else return;
    renderCatRows();
  });

  $('cat-suggest').addEventListener('click', e => {
    const b = e.target.closest('[data-add-tag]');
    if (!b || !catDraft.length) return;
    const i = b.dataset.to != null ? +b.dataset.to
      : lastTagInput != null && catDraft[lastTagInput] ? lastTagInput : catDraft.length - 1;
    catDraft[i].tags.push(b.dataset.addTag);
    renderCatRows();
  });

  $('cat-cancel').addEventListener('click', () => $('cat-dialog').close());
  $('cat-form').addEventListener('submit', e => { e.preventDefault(); saveCategories(); });
}
