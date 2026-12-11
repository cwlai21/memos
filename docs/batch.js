// ---- Batch select: pick memos (one by one, a whole day, or every filter match)
// and archive / pin / tag / move / merge / copy / delete them together.
// Uses globals from common.js and app.js.

Object.assign(state, { selecting: false, sel: new Set() });

function selBox(m) {
  return state.selecting
    ? `<span class="sel-box ${state.sel.has(m.id) ? 'on' : ''}" aria-hidden="true">${state.sel.has(m.id) ? '✓' : ''}</span>` : '';
}

function selDayBtn(key, memos) {
  if (!state.selecting || !memos.length) return '';
  const all = memos.every(m => state.sel.has(m.id));
  return `<button class="sel-day" data-sel-day="${key}">${all ? 'Unselect day' : 'Select day'}</button>`;
}

function enterSelect() {
  state.selecting = true;
  state.sel = new Set();
  renderList();
}

function exitSelect() {
  state.selecting = false;
  state.sel = new Set();
  renderList();
}

function toggleSel(ids, on) {
  for (const id of ids) (on ?? !state.sel.has(id)) ? state.sel.add(id) : state.sel.delete(id);
  // Update in place (cheaper than a full re-render and keeps scroll position).
  document.querySelectorAll('.memo[data-id]').forEach(card => {
    const yes = state.sel.has(+card.dataset.id);
    card.classList.toggle('selected', yes);
    const box = card.querySelector('.sel-box');
    if (box) { box.classList.toggle('on', yes); box.textContent = yes ? '✓' : ''; }
  });
  document.querySelectorAll('[data-sel-day]').forEach(b => {
    const ids = [...document.querySelectorAll(`.day[data-day="${b.dataset.selDay}"] .memo[data-id]`)].map(c => +c.dataset.id);
    b.textContent = ids.length && ids.every(id => state.sel.has(id)) ? 'Unselect day' : 'Select day';
  });
  renderBatchBar();
}

function renderListTools() {
  const filtered = !isWeekMode();
  $('list-tools').innerHTML = state.selecting
    ? `${filtered ? '<button class="link-btn" id="sel-all-matching">Select all matching</button>' : ''}
       <button class="link-btn" id="sel-loaded">Select all shown</button>`
    : `<button class="btn ghost small" id="sel-start">☑ Select</button>`;
}

function renderBatchBar() {
  const bar = $('batch-bar');
  bar.classList.toggle('hidden', !state.selecting);
  document.body.classList.toggle('batching', state.selecting);
  if (!state.selecting) return;
  const n = state.sel.size;
  const archived = state.view === 'archived';
  const sel = state.memos.filter(m => state.sel.has(m.id));
  const allPinned = sel.length && sel.length === n && sel.every(m => m.pinned);
  const b = (act, label, extra = '') => `<button class="bb" data-batch="${act}" ${n ? '' : 'disabled'} ${extra}>${label}</button>`;
  bar.innerHTML = `
    <span class="bb-count">${n} selected</span>
    <div class="bb-actions">
      ${archived ? b('restore', '↩ Restore') : `
        ${b('archive', '🗄 Archive')}
        ${b(allPinned ? 'unpin' : 'pin', allPinned ? '📌 Unpin' : '📌 Pin')}
        ${b('addtag', '＋ Tag')}
        ${b('removetag', '− Tag')}
        ${b('move', '📅 Move date')}
        ${b('merge', '🔗 Merge', n < 2 ? 'disabled' : '')}
        ${b('copy', '📋 Copy')}`}
      ${b('delete', '🗑 Delete', 'data-danger')}
    </div>
    <button class="bb bb-done" data-batch="done">Done</button>`;
}

// All ids matching the current filters (not just the loaded page).
async function selectAllMatching() {
  const rows = await fetchAll(() => baseQuery(db.from('memos').select('id')).order('created_at', { ascending: false }));
  toggleSel(rows.map(r => r.id), true);
  toast(`${rows.length} memo${rows.length === 1 ? '' : 's'} selected`);
}

// Full rows for the selection (some may not be on screen after "select all matching").
async function selectedRows() {
  const ids = [...state.sel];
  const have = state.memos.filter(m => state.sel.has(m.id));
  const missing = ids.filter(id => !have.some(m => m.id === id));
  let more = [];
  for (let i = 0; i < missing.length; i += 200) {
    const { data, error } = await db.from('memos').select('*').in('id', missing.slice(i, i + 200));
    if (error) throw error;
    more = more.concat(data);
  }
  return [...have, ...more].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

// Small input dialog (tag name / date). Resolves to the value or null.
function askBatch({ title, type = 'text', value = '', placeholder = '', options = [] }) {
  return new Promise(resolve => {
    const dlg = $('batch-dialog');
    $('bd-title').textContent = title;
    const input = $('bd-input');
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    $('bd-options').innerHTML = options.map(o => {
      const c = categoryForTag(o, state.cats);
      return `<button type="button" class="chip" data-opt="${escapeHtml(o)}" ${c ? `style="--cat: var(--cat-${c.color})"` : ''}>#${escapeHtml(o)}</button>`;
    }).join('');
    const done = v => { dlg.close(); dlg.onclose = null; resolve(v); };
    $('bd-options').onclick = e => { const o = e.target.closest('[data-opt]'); if (o) input.value = o.dataset.opt; };
    $('bd-cancel').onclick = () => done(null);
    $('bd-form').onsubmit = e => { e.preventDefault(); done(input.value.trim() || null); };
    dlg.onclose = () => resolve(null);
    dlg.showModal();
    input.focus();
  });
}

async function eachUpdate(rows, patchFor) {
  let changed = 0;
  await Promise.all(rows.map(async m => {
    const patch = patchFor(m);
    if (!patch) return;
    const { error } = await db.from('memos').update(patch).eq('id', m.id);
    if (error) throw error;
    changed++;
  }));
  return changed;
}

async function runBatch(act) {
  if (act === 'done') return exitSelect();
  const n = state.sel.size;
  if (!n) return;
  const ids = [...state.sel];
  const plural = k => `${k} memo${k === 1 ? '' : 's'}`;
  let keep = false;   // keep the selection after actions that don't move memos away
  try {
    switch (act) {
      case 'archive': {
        const { error } = await db.from('memos').update({ archived: true, pinned: false }).in('id', ids);
        if (error) throw error;
        toast(`Archived ${plural(n)}`);
        break;
      }
      case 'restore': {
        const { error } = await db.from('memos').update({ archived: false }).in('id', ids);
        if (error) throw error;
        toast(`Restored ${plural(n)}`);
        break;
      }
      case 'pin': case 'unpin': {
        const { error } = await db.from('memos').update({ pinned: act === 'pin' }).in('id', ids);
        if (error) throw error;
        toast(`${act === 'pin' ? 'Pinned' : 'Unpinned'} ${plural(n)}`);
        keep = true;
        break;
      }
      case 'addtag': case 'removetag': {
        const rows = await selectedRows();
        const used = [...new Set(rows.flatMap(m => m.tags))];
        const tag = await askBatch({
          title: act === 'addtag' ? `Add a tag to ${plural(n)}` : `Remove a tag from ${plural(n)}`,
          placeholder: 'tag', options: act === 'addtag' ? state.allTags.slice(0, 30) : used,
        });
        if (!tag) return;
        const fn = act === 'addtag' ? addTagToContent : removeTagFromContent;
        const k = await eachUpdate(rows, m => {
          const content = fn(m.content, tag);
          return content === m.content ? null : { content, tags: extractTags(content) };
        });
        toast(`${act === 'addtag' ? 'Added' : 'Removed'} #${tag.replace(/^#+/, '')} ${act === 'addtag' ? 'to' : 'from'} ${plural(k)}`);
        keep = true;
        break;
      }
      case 'move': {
        const rows = await selectedRows();
        const day = await askBatch({ title: `Move ${plural(n)} to…`, type: 'date', value: localDateStr(new Date(rows[0].created_at)) });
        if (!day) return;
        await eachUpdate(rows, m => {
          const d = new Date(m.created_at);
          const t = new Date(`${day}T00:00:00`);
          t.setHours(d.getHours(), d.getMinutes(), d.getSeconds());   // keep each memo's time of day
          return { created_at: t.toISOString() };
        });
        toast(`Moved ${plural(n)} to ${day}`);
        break;
      }
      case 'merge': {
        if (n < 2) return;
        const rows = await selectedRows();
        if (!confirm(`Merge ${plural(n)} into one (oldest first)? The originals are replaced.`)) return;
        const [first, ...rest] = rows;
        const content = mergeContents(rows.map(m => m.content));
        const { error } = await db.from('memos').update({
          content, tags: extractTags(content),
          attachments: rows.flatMap(m => m.attachments),
          pinned: rows.some(m => m.pinned),
        }).eq('id', first.id);
        if (error) throw error;
        const { error: e2 } = await db.from('memos').delete().in('id', rest.map(m => m.id));
        if (e2) throw e2;
        toast(`Merged ${plural(n)}`);
        break;
      }
      case 'copy': {
        const rows = await selectedRows();
        await navigator.clipboard.writeText(mergeContents(rows.map(m => m.content)));
        toast(`Copied ${plural(n)}`);
        keep = true;
        break;
      }
      case 'delete': {
        if (!confirm(`Delete ${plural(n)} permanently?`)) return;
        const rows = await selectedRows();
        const { error } = await db.from('memos').delete().in('id', ids);
        if (error) throw error;
        const paths = rows.flatMap(m => m.attachments.map(a => a.path));
        if (paths.length) await db.storage.from(BUCKET).remove(paths);
        toast(`Deleted ${plural(n)}`);
        break;
      }
    }
  } catch (e) {
    toast(e.message || String(e), true);
    return;
  }
  if (!keep) state.sel = new Set();
  refresh();
}

function wireBatch() {
  $('list-tools').addEventListener('click', e => {
    if (e.target.id === 'sel-start') enterSelect();
    if (e.target.id === 'sel-loaded') toggleSel(state.memos.map(m => m.id), true);
    if (e.target.id === 'sel-all-matching') selectAllMatching().catch(err => toast(err.message, true));
  });
  $('batch-bar').addEventListener('click', e => {
    const b = e.target.closest('[data-batch]');
    if (b && !b.disabled) runBatch(b.dataset.batch);
  });
  // Runs before the normal card handlers (capture), so taps select instead of opening things.
  $('memo-list').addEventListener('click', e => {
    if (!state.selecting) return;
    const day = e.target.closest('[data-sel-day]');
    if (day) {
      const ids = [...document.querySelectorAll(`.day[data-day="${day.dataset.selDay}"] .memo[data-id]`)].map(c => +c.dataset.id);
      toggleSel(ids, !ids.every(id => state.sel.has(id)));
    } else {
      const card = e.target.closest('.memo[data-id]');
      if (!card || (e.target.closest('a') && !e.target.closest('a.img-link'))) return;   // photo tap selects too
      toggleSel([+card.dataset.id]);
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.selecting && !$('batch-dialog').open) exitSelect(); });
}
