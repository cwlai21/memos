// ---- Supabase init ----
const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const BUCKET = 'memo-attachments';
const PAGE = 30;
const DRAFT_KEY = 'memos-draft';

// ---- State ----
const state = {
  user:      null,
  view:      'home',     // 'home' | 'archived'
  tag:       null,       // active tag filter
  cat:       null,       // active category filter (category id)
  catDefs:   [],         // categories as saved in user metadata
  cats:      [],         // catDefs plus tags learned from memos (used for display/filtering)
  tagRows:   [],         // tags of every non-archived memo, for learning
  allTags:   [],         // every tag in use, for category matching/suggestions
  date:      null,       // active day filter, 'YYYY-MM-DD'
  search:    '',
  memos:     [],
  hasMore:   false,
  pending:   [],         // Files queued in the composer
  composeDate: null,     // Date to backdate the next memo to (null = now)
  week:      0,          // week view offset: 0 = this week, -1 = last week, ...
  urlCache:  {},         // storage path -> { url, exp }
  loadToken: 0,          // guards against out-of-order list responses
};

const $ = id => document.getElementById(id);

// ---- Helpers ----
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 3000);
}

function relativeTime(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// <input type="datetime-local"> wants local "YYYY-MM-DDTHH:MM".
function toLocalInput(d) {
  return `${localDateStr(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderComposeDate() {
  const d = state.composeDate;
  $('compose-date-chip').innerHTML = d
    ? `📅 ${d.toLocaleString('en', { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' })}
       <button type="button" id="compose-date-clear" aria-label="Use current time">×</button>` : '';
  $('compose-date-chip').classList.toggle('hidden', !d);
  $('compose-date').value = toLocalInput(d || new Date());
  $('compose-date').max = toLocalInput(new Date());
  $('compose-save').textContent = d ? `Save to ${d.toLocaleDateString('en', { month: 'short', day: 'numeric' })}` : 'Save';
}

// Picking a past day on the heatmap makes it the default date for new memos.
function syncComposeDateWithFilter() {
  if (state.date && state.date !== localDateStr(new Date())) {
    const now = new Date();
    const d = new Date(`${state.date}T00:00:00`);
    d.setHours(now.getHours(), now.getMinutes());
    state.composeDate = d;
  } else {
    state.composeDate = null;
  }
  renderComposeDate();
}

function readDraft() {
  try { return localStorage.getItem(DRAFT_KEY) || ''; } catch { return ''; }
}
function writeDraft(v) {
  try { v ? localStorage.setItem(DRAFT_KEY, v) : localStorage.removeItem(DRAFT_KEY); } catch {}
}

// ---- Attachments ----
async function uploadFiles(files) {
  const out = [];
  for (const file of files) {
    const safe = file.name.replace(/[^\w.\-]+/g, '_').slice(-80);
    const path = `${state.user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
    const { error } = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined });
    if (error) throw error;
    out.push({ path, name: file.name, type: file.type || '' });
  }
  return out;
}

async function signUrls(paths) {
  const now = Date.now();
  const need = paths.filter(p => !(state.urlCache[p] && state.urlCache[p].exp > now + 60_000));
  if (!need.length) return;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls(need, 3600);
  if (error) { console.error(error); return; }
  for (const d of data) if (d.signedUrl) state.urlCache[d.path] = { url: d.signedUrl, exp: now + 3600_000 };
}

function attachmentsHtml(list, editable = false) {
  if (!list || !list.length) return '';
  // One photo: shown at its own shape (no cropping). Several: a grid of tiles.
  const photos = list.filter(a => a.type.startsWith('image/')).length;
  return `<div class="attachments ${photos === 1 ? 'one-photo' : ''}">${list.map((a, i) => {
    const url = state.urlCache[a.path]?.url || '#';
    const remove = editable ? `<button type="button" class="att-remove" data-idx="${i}" aria-label="Remove">×</button>` : '';
    if (a.type.startsWith('image/')) {
      // Tap opens the in-page viewer (lightbox.js); the href is only a fallback.
      return `<div class="att"><a class="img-link" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async" /></a>${remove}</div>`;
    }
    return `<div class="att file"><a href="${url}" target="_blank" rel="noopener">📄 ${escapeHtml(a.name)}</a>${remove}</div>`;
  }).join('')}</div>`;
}

// ---- Data ----
function baseQuery(q) {
  q = q.eq('archived', state.view === 'archived');
  if (state.tag) q = q.contains('tags', [state.tag]);
  if (state.cat) {
    const cat = state.cats.find(c => c.id === state.cat);
    // Category tags match case-insensitively, so include every spelling in use.
    if (cat) q = q.overlaps('tags', [...new Set([...cat.tags, ...state.allTags.filter(t => categoryForTag(t, [cat]))])]);
  }
  if (state.search) q = q.ilike('content', `%${state.search.replace(/[\\%_]/g, c => '\\' + c)}%`);
  if (state.date) {
    const start = new Date(state.date + 'T00:00:00');
    const end = new Date(start); end.setDate(end.getDate() + 1);
    q = q.gte('created_at', start.toISOString()).lt('created_at', end.toISOString());
  }
  return q;
}

// Home with no filters shows one week, grouped by day; anything else is a
// paged list (also grouped by day).
const isWeekMode = () => state.view === 'home' && !state.tag && !state.cat && !state.date && !state.search;

async function loadWeek(token) {
  const { start, end } = periodRange('week', state.week);
  const [week, pinned, upcoming] = await Promise.all([
    fetchAll(() => db.from('memos').select('*').eq('archived', false)
      .gte('created_at', start.toISOString()).lt('created_at', end.toISOString())
      .order('created_at', { ascending: false })),
    state.week === 0
      ? db.from('memos').select('*').eq('archived', false).eq('pinned', true).order('created_at', { ascending: false }).then(r => r.data || [])
      : [],
    state.week === 0   // reminders from an hour ago onward, soonest first
      ? db.from('memos').select('*').eq('archived', false).gte('remind_at', new Date(Date.now() - 3600e3).toISOString())
          .order('remind_at', { ascending: true }).then(r => r.data || [])
      : [],
  ]);
  if (token !== state.loadToken) return;
  state.upcoming = upcoming;
  const seen = new Set();
  const memos = [...upcoming, ...pinned, ...week].filter(m => !seen.has(m.id) && seen.add(m.id));
  await signUrls(memos.flatMap(m => m.attachments.map(a => a.path)));
  if (token !== state.loadToken) return;
  state.memos = memos;
  state.hasMore = false;
  renderList();
}

async function loadMemos(reset = true) {
  const token = ++state.loadToken;
  if (isWeekMode()) {
    try { await loadWeek(token); } catch (e) { toast(e.message || String(e), true); }
    return;
  }
  const offset = reset ? 0 : state.memos.length;
  let q = baseQuery(db.from('memos').select('*'));
  if (state.view === 'home') q = q.order('pinned', { ascending: false });
  q = q.order('created_at', { ascending: false }).range(offset, offset + PAGE - 1);
  const { data, error } = await q;
  if (token !== state.loadToken) return;
  if (error) { toast(error.message, true); return; }
  await signUrls(data.flatMap(m => m.attachments.map(a => a.path)));
  if (token !== state.loadToken) return;
  state.memos = reset ? data : state.memos.concat(data);
  state.hasMore = data.length === PAGE;
  renderList();
}

// Tag counts + heatmap come from all non-archived memos (paged past the 1000-row cap).
async function loadStats() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('memos').select('tags, created_at')
      .eq('archived', false).range(from, from + 999);
    if (error) { console.error(error); return; }
    rows.push(...data);
    if (data.length < 1000) break;
  }
  state.tagRows = rows;
  applyCats();
  renderTags(rows);
  renderCategories(rows);
  renderHeatmap(rows);
}

function refresh() {
  const recap = state.view === 'recap';
  $('timeline').classList.toggle('hidden', recap);
  $('search').classList.toggle('hidden', recap);
  $('recap').classList.toggle('hidden', !recap);
  loadStats();
  if (recap) loadRecap(); else loadMemos(true);
}

// ---- Rendering ----
function renderTags(rows) {
  const counts = {};
  for (const r of rows) for (const t of r.tags) counts[t] = (counts[t] || 0) + 1;
  const tags = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  state.allTags = tags;
  state.tagCounts = counts;
  // With categories, tags nest under them (categories.js); only unsorted ones are listed here.
  const hasCats = state.cats.length > 0;
  const loose = hasCats ? tags.filter(t => !categoryForTag(t, state.cats)) : tags;
  $('tag-title').textContent = hasCats ? 'Unsorted tags' : 'Tags';
  $('tag-title').classList.toggle('hidden', hasCats && !loose.length);
  $('tag-list').innerHTML = loose.length
    ? loose.map(t => `<li class="tag-li"><button class="tag-btn ${state.tag === t ? 'active' : ''}" data-tag="${escapeHtml(t)}">
        <span>#${escapeHtml(t)}</span><span class="count">${counts[t]}</span></button>${hasCats ? assignControls(t) : ''}</li>`).join('')
    : hasCats ? '' : '<li class="muted small">Write #tag in a memo</li>';
}

function renderHeatmap(rows) {
  const counts = {};
  for (const r of rows) {
    const k = localDateStr(new Date(r.created_at));
    counts[k] = (counts[k] || 0) + 1;
  }
  // 12 full weeks ending with the current week, columns = weeks, rows = Sun..Sat
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - today.getDay() - 7 * 11);
  const todayStr = localDateStr(today);
  let cells = '';
  for (let d = new Date(start); d <= today || d.getDay() !== 0; d.setDate(d.getDate() + 1)) {
    const k = localDateStr(d);
    const n = counts[k] || 0;
    const lvl = n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4;
    const future = d > today;
    cells += `<button class="hm-cell l${lvl} ${future ? 'future' : ''} ${state.date === k ? 'sel' : ''} ${k === todayStr ? 'today' : ''}"
      data-date="${k}" title="${k}: ${n} memo${n === 1 ? '' : 's'}" ${future ? 'disabled' : ''}></button>`;
  }
  $('heatmap').innerHTML = cells;
}

function renderFilterBar() {
  const chips = [];
  const cat = state.cats.find(c => c.id === state.cat);
  if (cat) chips.push(`<button class="chip" data-clear="cat" style="--cat: var(--cat-${cat.color})">${escapeHtml(cat.icon)} ${escapeHtml(cat.name)} ×</button>`);
  if (state.tag) {
    // Same look as the selected tag in the sidebar: solid, in its category's color.
    const tc = categoryForTag(state.tag, state.cats);
    chips.push(`<button class="chip filter-tag ${tc ? 'solid' : ''}" data-clear="tag" ${tc ? `style="--cat: var(--cat-${tc.color})"` : ''}>#${escapeHtml(state.tag)} ×</button>`);
  }
  if (state.date) chips.push(`<button class="chip" data-clear="date">${state.date} ×</button>`);
  $('filter-bar').innerHTML = chips.join('');
  $('filter-bar').classList.toggle('hidden', !chips.length);
}

function memoHtml(m, withDate = false) {
  const archived = state.view === 'archived';
  const edited = new Date(m.updated_at) - new Date(m.created_at) > 60_000;
  const cat = categoryFor(m.tags, state.cats);
  return `
  <article class="memo card ${m.pinned && !archived ? 'pinned' : ''} ${catClass(cat)} ${state.selecting ? 'selecting' : ''} ${state.sel.has(m.id) ? 'selected' : ''}" data-id="${m.id}" ${catStyle(cat)}>
    <header class="memo-head">
      ${selBox(m)}
      ${catBadge(cat)}
      <time title="${new Date(m.created_at).toLocaleString()}${edited ? ' · edited ' + new Date(m.updated_at).toLocaleString() : ''}">
        ${withDate ? new Date(m.created_at).toLocaleDateString('en', { month: 'short', day: 'numeric' }) + ' · ' : ''}${new Date(m.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}${edited ? '<span class="edited"> · edited</span>' : ''}
      </time>
      ${m.pinned && !archived ? '<span class="pin-badge">📌 Pinned</span>' : ''}
      <details class="menu">
        <summary class="icon-btn" aria-label="Actions">⋯</summary>
        <div class="menu-pop">
          ${archived
            ? `<button data-act="restore">Restore</button>`
            : `<button data-act="edit">Edit</button>
               <button data-act="pin">${m.pinned ? 'Unpin' : 'Pin'}</button>
               ${m.remind_at ? '<button data-act="unremind">Remove reminder</button>' : ''}
               <button data-act="copy">Copy text</button>
               <button data-act="archive">Archive</button>`}
          <button data-act="delete" class="danger">Delete</button>
        </div>
      </details>
    </header>
    ${m.remind_at ? `<div class="remind-line">${remindPill(m)}</div>` : ''}
    <div class="memo-body md">${renderMemoBody(m.content, cat)}</div>
    ${attachmentsHtml(m.attachments)}
  </article>`;
}

function renderList() {
  renderFilterBar();
  $('composer').classList.toggle('hidden', state.view === 'archived' || state.selecting);
  updateComposeCategory();
  $('memo-list').innerHTML = isWeekMode() ? weekHtml() : groupedHtml(state.memos);
  renderWeekBar();
  renderListTools();
  renderBatchBar();
  decorateTags($('memo-list'));
  $('memo-list').querySelectorAll('.memo-body a').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  $('memo-list').querySelectorAll('.memo-body').forEach(body => {
    body.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = state.view === 'archived' || state.selecting;
      cb.dataset.task = i;   // index within its own memo
    });
  });
  $('load-more').classList.toggle('hidden', !state.hasMore);
  const filtered = state.tag || state.cat || state.date || state.search;
  $('empty').textContent = filtered ? 'Nothing matches.' : state.view === 'archived' ? 'No archived memos.' : 'No memos yet.';
  $('empty').classList.toggle('hidden', state.memos.length > 0 || isWeekMode());
}

function dayLabel(key) {
  const d = new Date(key + 'T00:00:00');
  const today = localDateStr(new Date());
  const y = new Date(); y.setDate(y.getDate() - 1);
  const label = d.toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  return key === today ? `${label} · Today` : key === localDateStr(y) ? `${label} · Yesterday` : label;
}

function daySection(key, memos, { addable = false } = {}) {
  const head = `<div class="day-head"><span>${dayLabel(key)}</span>
    ${memos.length ? `<span class="day-count">${memos.length}</span>` : ''}
    ${selDayBtn(key, memos)}
    ${addable && state.view === 'home' && !state.selecting ? `<button class="day-add" data-add-day="${key}" aria-label="Add a memo on ${key}">＋</button>` : ''}</div>`;
  return `<section class="day ${memos.length ? '' : 'empty-day'}" data-day="${key}">${head}
    ${memos.length ? `<div class="day-memos">${memos.map(m => memoHtml(m)).join('')}</div>` : ''}</section>`;
}

function byDay(memos) {
  const groups = new Map();
  for (const m of memos) {
    const k = localDateStr(new Date(m.created_at));
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  return groups;
}

// Paged list (filters, archive): a section for each date that has memos.
function groupedHtml(memos) {
  const pinned = state.view === 'home' && !state.date ? memos.filter(m => m.pinned) : [];
  const rest = memos.filter(m => !pinned.includes(m));
  return (pinned.length ? `<section class="day pinned-day"><div class="day-head"><span>📌 Pinned</span></div><div class="day-memos">${pinned.map(m => memoHtml(m, true)).join('')}</div></section>` : '') +
    [...byDay(rest)].map(([k, ms]) => daySection(k, ms, { addable: !!state.date })).join('');
}

// Week view: every day of the week up to today, newest first; empty days stay as slim rows.
function weekHtml() {
  const { start, end } = periodRange('week', state.week);
  const upIds = new Set(state.week === 0 ? (state.upcoming || []).map(m => m.id) : []);
  const upcoming = state.memos.filter(m => upIds.has(m.id));
  const pinned = state.week === 0 ? state.memos.filter(m => m.pinned && !upIds.has(m.id)) : [];
  const groups = byDay(state.memos.filter(m => !pinned.includes(m) && !upIds.has(m.id)));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  let html = upcomingHtml(upcoming);
  html += pinned.length
    ? `<section class="day pinned-day"><div class="day-head"><span>📌 Pinned</span></div><div class="day-memos">${pinned.map(m => memoHtml(m, true)).join('')}</div></section>` : '';
  for (let d = new Date(end.getTime() - 86400000); d >= start; d.setDate(d.getDate() - 1)) {
    if (d > today) continue;
    const k = localDateStr(d);
    html += daySection(k, groups.get(k) || [], { addable: true });
  }
  return html;
}

function renderWeekBar() {
  const show = isWeekMode();
  $('week-bar').classList.toggle('hidden', !show);
  if (!show) return;
  const { label } = periodRange('week', state.week);
  const { start, end } = periodRange('week', state.week);
  const n = state.memos.filter(m => new Date(m.created_at) >= start && new Date(m.created_at) < end).length;
  $('week-label').innerHTML = `<strong>${state.week === 0 ? 'This week' : state.week === -1 ? 'Last week' : label.split(',')[0]}</strong>
    <span class="muted small">${label} · ${n} memo${n === 1 ? '' : 's'}</span>`;
  $('week-next').disabled = state.week >= 0;
  $('week-today').classList.toggle('hidden', state.week === 0);
}

function addOnDay(key) {
  if (key === localDateStr(new Date())) state.composeDate = null;
  else {
    const now = new Date();
    const d = new Date(key + 'T00:00:00');
    d.setHours(now.getHours(), now.getMinutes());
    state.composeDate = d;
  }
  renderComposeDate();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('compose-text').focus({ preventScroll: true });
}

function renderComposerAttachments() {
  $('compose-attachments').innerHTML = state.pending.map((f, i) =>
    `<span class="chip">${escapeHtml(f.name)} <button type="button" data-idx="${i}" aria-label="Remove">×</button></span>`
  ).join('');
}

// ---- Memo actions ----
const findMemo = id => state.memos.find(m => m.id === id);

async function createMemo() {
  const text = $('compose-text').value.trim();
  if (!text && !state.pending.length) return;
  const btn = $('compose-save');
  btn.disabled = true;
  try {
    const attachments = await uploadFiles(state.pending);
    const row = { content: text, tags: extractTags(text), attachments };
    if (state.composeDate) row.created_at = row.updated_at = state.composeDate.toISOString();
    const remind = readRemindRow($('compose-remind'));
    if (remind.remind_at) Object.assign(row, remind);
    const { error } = await db.from('memos').insert(row);
    if (error) throw error;
    if (!state.date) { state.composeDate = null; renderComposeDate(); }
    resetComposeRemind();
    if (remind.remind_at) toast(`⏰ Reminder set for ${fmtRemind(new Date(remind.remind_at))}`);
    $('compose-text').value = '';
    writeDraft('');
    state.pending = [];
    renderComposerAttachments();
    autoGrow($('compose-text'));
    refresh();
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    btn.disabled = false;
  }
}

async function updateMemo(id, patch) {
  const { error } = await db.from('memos').update(patch).eq('id', id);
  if (error) { toast(error.message, true); return false; }
  return true;
}

async function deleteMemo(m) {
  if (!confirm('Delete this memo permanently?')) return;
  const { error } = await db.from('memos').delete().eq('id', m.id);
  if (error) { toast(error.message, true); return; }
  if (m.attachments.length) await db.storage.from(BUCKET).remove(m.attachments.map(a => a.path));
  refresh();
}

function startEdit(m) {
  const card = document.querySelector(`.memo[data-id="${m.id}"]`);
  let attachments = [...m.attachments];
  let added = [];
  card.classList.add('editing');
  card.innerHTML = `
    <textarea class="edit-text">${escapeHtml(m.content)}</textarea>
    <div class="edit-atts"></div>
    <div class="remind-row ${m.remind_at ? '' : 'hidden'}">${remindRowHtml(m.remind_at, m.remind_lead ?? 60)}</div>
    <div class="composer-bar">
      <label class="icon-btn" title="Attach">📎<input type="file" multiple hidden class="edit-file" /></label>
      <button type="button" class="icon-btn edit-remind-btn ${m.remind_at ? 'on' : ''}" title="Reminder">⏰</button>
      <label class="date-in" title="Date">📅 <input type="datetime-local" class="edit-date" value="${toLocalInput(new Date(m.created_at))}" max="${toLocalInput(new Date())}" /></label>
      <span class="hint">⌘/Ctrl + Enter · Esc</span>
      <button type="button" class="btn ghost" data-edit="cancel">Cancel</button>
      <button type="button" class="btn primary" data-edit="save">Save</button>
    </div>`;
  const ta = card.querySelector('.edit-text');
  const drawAtts = () => {
    card.querySelector('.edit-atts').innerHTML = attachmentsHtml(attachments, true) +
      added.map(f => `<span class="chip">${escapeHtml(f.name)}</span>`).join('');
  };
  drawAtts();
  autoGrow(ta);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);

  const save = async () => {
    const text = ta.value.trim();
    try {
      const uploaded = await uploadFiles(added);
      const removed = m.attachments.filter(a => !attachments.includes(a));
      const patch = { content: text, tags: extractTags(text), attachments: [...attachments, ...uploaded] };
      const dateVal = card.querySelector('.edit-date').value;
      if (dateVal && dateVal !== toLocalInput(new Date(m.created_at))) patch.created_at = new Date(dateVal).toISOString();
      const remind = readRemindRow(card.querySelector('.remind-row'));
      const remindChanged = (remind.remind_at || null) !== (m.remind_at ? new Date(m.remind_at).toISOString() : null)
        || (remind.remind_at && remind.remind_lead !== m.remind_lead);
      if (remindChanged) Object.assign(patch, { remind_at: remind.remind_at, remind_lead: remind.remind_lead ?? 60, reminded_at: null });
      const ok = await updateMemo(m.id, patch);
      if (ok && removed.length) await db.storage.from(BUCKET).remove(removed.map(a => a.path));
      if (ok) refresh();
    } catch (e) { toast(e.message || String(e), true); }
  };

  ta.addEventListener('input', () => autoGrow(ta));
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
    if (e.key === 'Escape') renderList();
  });
  card.querySelector('.edit-file').addEventListener('change', e => { added.push(...e.target.files); e.target.value = ''; drawAtts(); });
  card.addEventListener('click', e => {
    if (e.target.closest('.edit-remind-btn')) {
      const row = card.querySelector('.remind-row');
      const opening = row.classList.contains('hidden');
      row.classList.toggle('hidden', !opening);
      e.target.closest('.edit-remind-btn').classList.toggle('on', opening);
      if (opening && !row.querySelector('.remind-at').value) {
        const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0);
        row.querySelector('.remind-at').value = toLocalInput(d);
      }
      return;
    }
    if (e.target.closest('.remind-clear')) {
      const row = card.querySelector('.remind-row');
      row.querySelector('.remind-at').value = '';
      row.classList.add('hidden');
      card.querySelector('.edit-remind-btn').classList.remove('on');
      return;
    }
    const rm = e.target.closest('.att-remove');
    if (rm) { attachments.splice(+rm.dataset.idx, 1); drawAtts(); return; }
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    if (b.dataset.edit === 'cancel') renderList(); else save();
  });
}

async function exportAll() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('memos').select('*').order('created_at').range(from, from + 999);
    if (error) { toast(error.message, true); return; }
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `memos-${localDateStr(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- UI wiring ----
function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.6) + 'px';
}

function setFilter(patch) {
  // Picking a tag or day from the sidebar while on Recap jumps back to the timeline.
  if (state.view === 'recap' && !patch.view && (patch.tag || patch.cat || patch.date)) patch.view = 'home';
  Object.assign(state, patch);
  if ('date' in patch) syncComposeDateWithFilter();
  if ('view' in patch) { state.selecting = false; state.sel = new Set(); }
  document.querySelectorAll('.view-btn').forEach(x => x.classList.toggle('active', x.dataset.view === state.view));
  closeSidebar();
  window.scrollTo({ top: 0 });
  refresh();
}

function openSidebar()  { $('sidebar').classList.add('open'); $('scrim').classList.remove('hidden'); }
function closeSidebar() { $('sidebar').classList.remove('open'); $('scrim').classList.add('hidden'); }

function wireUi() {
  const ta = $('compose-text');
  ta.value = readDraft();
  autoGrow(ta);
  ta.addEventListener('input', () => { autoGrow(ta); writeDraft(ta.value); updateComposeCategory(); });
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); createMemo(); }
  });
  ta.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); state.pending.push(...files); renderComposerAttachments(); }
  });
  $('composer').addEventListener('submit', e => { e.preventDefault(); createMemo(); });
  $('compose-file').addEventListener('change', e => {
    state.pending.push(...e.target.files);
    e.target.value = '';
    renderComposerAttachments();
  });
  $('compose-date').addEventListener('change', e => {
    const v = e.target.value;
    const d = v ? new Date(v) : null;
    // Picking (roughly) the current time means "now", not a backdate.
    state.composeDate = d && Date.now() - d > 60_000 ? d : null;
    renderComposeDate();
  });
  $('compose-date-btn').addEventListener('click', () => {
    const inp = $('compose-date');
    try { inp.showPicker(); } catch { inp.focus(); inp.click(); }
  });
  $('compose-date-chip').addEventListener('click', e => {
    if (e.target.id === 'compose-date-clear') { state.composeDate = null; renderComposeDate(); }
  });
  $('compose-attachments').addEventListener('click', e => {
    const b = e.target.closest('button[data-idx]');
    if (b) { state.pending.splice(+b.dataset.idx, 1); renderComposerAttachments(); }
  });

  let searchTimer;
  $('search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = e.target.value.trim(); loadMemos(true); }, 250);
  });

  document.querySelectorAll('.view-btn').forEach(b => b.addEventListener('click', () => setFilter({ view: b.dataset.view })));

  $('tag-list').addEventListener('click', e => {
    const b = e.target.closest('.tag-btn');
    if (b) setFilter({ tag: state.tag === b.dataset.tag ? null : b.dataset.tag });
  });
  $('heatmap').addEventListener('click', e => {
    const c = e.target.closest('.hm-cell');
    if (c && !c.disabled) setFilter({ date: state.date === c.dataset.date ? null : c.dataset.date });
  });
  $('filter-bar').addEventListener('click', e => {
    const b = e.target.closest('[data-clear]');
    if (b) setFilter({ [b.dataset.clear]: null });
  });

  $('memo-list').addEventListener('click', async e => {
    const add = e.target.closest('[data-add-day]');
    if (add) { addOnDay(add.dataset.addDay); return; }
    const tag = e.target.closest('.tag');
    if (tag) { setFilter({ tag: tag.dataset.tag }); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const m = findMemo(+act.closest('.memo').dataset.id);
    act.closest('details').open = false;
    switch (act.dataset.act) {
      case 'edit':    startEdit(m); break;
      case 'pin':     if (await updateMemo(m.id, { pinned: !m.pinned })) loadMemos(true); break;
      case 'unremind': if (await updateMemo(m.id, { remind_at: null, reminded_at: null })) { loadMemos(true); toast('Reminder removed'); } break;
      case 'archive': if (await updateMemo(m.id, { archived: true, pinned: false })) { refresh(); toast('Archived'); } break;
      case 'restore': if (await updateMemo(m.id, { archived: false })) { refresh(); toast('Restored'); } break;
      case 'copy':    try { await navigator.clipboard.writeText(m.content); toast('Copied'); } catch { toast('Copy failed', true); } break;
      case 'delete':  deleteMemo(m); break;
    }
  });
  $('memo-list').addEventListener('change', async e => {
    const cb = e.target;
    if (cb.type !== 'checkbox' || cb.dataset.task == null) return;
    const m = findMemo(+cb.closest('.memo').dataset.id);
    const content = toggleTask(m.content, +cb.dataset.task);
    if (await updateMemo(m.id, { content })) m.content = content; else cb.checked = !cb.checked;
  });
  // Only one action menu open at a time; close on outside click.
  document.addEventListener('click', e => {
    document.querySelectorAll('details.menu[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
  });

  $('load-more').addEventListener('click', () => loadMemos(false));
  $('week-prev').addEventListener('click', () => { state.week--; loadMemos(true); });
  $('week-next').addEventListener('click', () => { if (state.week < 0) { state.week++; loadMemos(true); } });
  $('week-today').addEventListener('click', () => { state.week = 0; loadMemos(true); });
  $('menu-btn').addEventListener('click', openSidebar);
  $('scrim').addEventListener('click', closeSidebar);
  $('export-btn').addEventListener('click', exportAll);
  $('logout-btn').addEventListener('click', () => db.auth.signOut());

  $('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    $('login-error').textContent = '';
    const { error } = await db.auth.signInWithPassword({
      email: $('login-email').value.trim(),
      password: $('login-password').value,
    });
    if (error) $('login-error').textContent = error.message;
  });
}

// ---- Auth / boot ----
function showApp(user) {
  const changed = state.user?.id !== user?.id;
  state.user = user;
  // Later auth events re-send the cached session; only take its categories on
  // sign-in, so they can't overwrite the fresher copy from syncFromServer().
  if (changed) { state.catDefs = user?.user_metadata?.categories || []; applyCats(); }
  if (user) { renderCategories(); updateComposeCategory(); }
  $('login-view').classList.toggle('hidden', !!user);
  $('app-view').classList.toggle('hidden', !user);
  if (user && changed) { refresh(); syncFromServer(); }
  if (!user) { state.memos = []; $('memo-list').innerHTML = ''; }
}

// The session cached on this device holds the categories as they were at sign-in,
// so changes made on another device would be missing. Fetch the live user instead.
async function syncFromServer({ reload = false } = {}) {
  const { data, error } = await db.auth.getUser();
  if (error || !data?.user || data.user.id !== state.user?.id) return;
  const fresh = data.user.user_metadata?.categories || [];
  const changed = JSON.stringify(fresh) !== JSON.stringify(state.catDefs);
  state.user = data.user;
  if (changed) { state.catDefs = fresh; applyCats(); updateComposeCategory(); }
  if (changed || reload) refresh();
}

// Coming back to the app (e.g. phone home-screen app left in the background):
// pick up memos and categories written on other devices.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (state.user && hiddenAt && Date.now() - hiddenAt > 30_000) syncFromServer({ reload: true });
});

// Boot once every script (including recap.js) has loaded.
document.addEventListener('DOMContentLoaded', () => {
  wireUi();
  renderComposeDate();
  wireReminders();
  wireBatch();
  wireRecap();
  wireCategories();
  db.auth.getSession().then(({ data }) => showApp(data.session?.user || null));
  db.auth.onAuthStateChange((_event, session) => showApp(session?.user || null));
});
