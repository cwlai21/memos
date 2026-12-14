// ---- Recap view: period stats, "on this day", sharing as image or link ----
// Uses globals from common.js and app.js (db, state, $, toast, signUrls, ...).

const SHARE_URL_TTL = 365 * 24 * 3600;   // photo links inside a shared recap last a year

Object.assign(state, {
  recapKind:   'week',
  recapOffset: 0,
  recapMemos:  [],
  recapPast:   [],      // "on this day" memos from earlier years
  recapStats:  null,
  recapSel:    new Set(),
  recapToken:  0,
});

async function fetchAll(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function loadRecap() {
  const token = ++state.recapToken;
  const { start, end, label } = periodRange(state.recapKind, state.recapOffset);
  $('recap-label').textContent = label;
  $('recap-next').disabled = state.recapOffset >= 0;
  $('recap-body').innerHTML = '<p class="empty">Loading…</p>';
  try {
    const memos = await fetchAll(() => db.from('memos').select('*')
      .gte('created_at', start.toISOString()).lt('created_at', end.toISOString())
      .order('created_at', { ascending: false }));

    // Same calendar day in each of the previous 10 years.
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const ranges = [];
    for (let y = 1; y <= 10; y++) {
      const s = new Date(today); s.setFullYear(today.getFullYear() - y);
      const e = new Date(s); e.setDate(s.getDate() + 1);
      ranges.push(`and(created_at.gte.${s.toISOString()},created_at.lt.${e.toISOString()})`);
    }
    const { data: past, error } = await db.from('memos').select('*').or(ranges.join(','))
      .order('created_at', { ascending: false });
    if (error) throw error;

    await signUrls([...memos, ...past].flatMap(m => m.attachments.map(a => a.path)));
    if (token !== state.recapToken) return;
    state.recapMemos = memos;
    state.recapPast = past;
    state.recapStats = computeRecap(memos, state.cats);
    state.recapSel = new Set([...state.recapSel].filter(id => memos.some(m => m.id === id)));
    renderRecap();
    loadSharedLinks();
  } catch (e) {
    if (token === state.recapToken) $('recap-body').innerHTML = `<p class="empty">${escapeHtml(e.message || String(e))}</p>`;
  }
}

function statTile(value, label) {
  return `<div class="stat card"><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>`;
}

function recapMemoHtml(m, selectable) {
  const cat = categoryFor(m.tags, state.cats);
  return `
  <article class="memo card recap-memo ${state.recapSel.has(m.id) ? 'selected' : ''} ${catClass(cat)}" data-id="${m.id}" ${catStyle(cat)}>
    <header class="memo-head">
      ${selectable ? `<label class="check"><input type="checkbox" class="sel" ${state.recapSel.has(m.id) ? 'checked' : ''} /> Share</label>` : ''}
      ${catBadge(cat)}
      <time title="${new Date(m.created_at).toLocaleString()}">${new Date(m.created_at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}</time>
    </header>
    <div class="memo-body md">${renderMemoBody(m.content, cat)}</div>
    ${attachmentsHtml(m.attachments)}
  </article>`;
}

function renderRecap() {
  const r = state.recapStats;
  const memos = state.recapMemos;
  const maxTag = r.tags[0]?.[1] || 1;
  const maxWd = Math.max(1, ...r.weekdays);
  const photos = memos.flatMap(m => m.attachments.filter(a => a.type.startsWith('image/')));
  const tasks = r.openTasks + r.doneTasks;

  let html = `
  <div class="stats">
    ${statTile(r.memos, 'memos')}
    ${statTile(r.activeDays, 'active days')}
    ${statTile(r.longestStreak, 'day streak')}
    ${statTile(r.photos, r.photos === 1 ? 'photo' : 'photos')}
    ${tasks ? statTile(`${r.doneTasks}/${tasks}`, 'tasks done') : ''}
  </div>`;

  if (state.recapOffset === 0 && state.recapPast.length) {
    html += `<h3 class="recap-h">On this day</h3>
      <div class="memo-list">${state.recapPast.map(m => recapMemoHtml(m, false)).join('')}</div>`;
  }

  if (!memos.length) {
    $('recap-body').innerHTML = html + '<p class="empty">No memos in this period.</p>';
    decorateTags($('recap-body'));
    updateShareCount();
    return;
  }

  html += `<div class="recap-grid">
    ${r.categories.length ? `<div class="card recap-card">
      <h3 class="recap-h">Categories</h3>
      ${r.categories.map(c => `
        <div class="bar-row" style="--cat: var(--cat-${c.color})"><span class="bar-label">${escapeHtml(c.icon || '')} ${escapeHtml(c.name)}</span>
          <span class="bar"><span style="width:${(c.count / r.categories[0].count) * 100}%;background:var(--cat)"></span></span><span class="bar-n">${c.count}</span></div>`).join('')}
    </div>` : ''}
    <div class="card recap-card">
      <h3 class="recap-h">Top tags</h3>
      ${r.tags.length ? r.tags.slice(0, 8).map(([t, c]) => {
        const cat = categoryForTag(t, state.cats);
        return `
        <div class="bar-row"><span class="bar-label">#${escapeHtml(t)}</span>
          <span class="bar"><span style="width:${(c / maxTag) * 100}%${cat ? `;background:var(--cat-${cat.color})` : ''}"></span></span><span class="bar-n">${c}</span></div>`;
      }).join('')
        : '<p class="muted small">No tags this period.</p>'}
    </div>
    <div class="card recap-card">
      <h3 class="recap-h">Busiest days</h3>
      <div class="wd-chart">${r.weekdays.map((n, i) => `
        <div class="wd" title="${WEEKDAYS[i]}: ${n}"><span class="wd-n">${n || ''}</span><span class="wd-bar" style="height:${(n / maxWd) * 100}%"></span><span class="wd-l">${WEEKDAYS[i][0]}</span></div>`).join('')}
      </div>
      ${r.busiestDay ? `<p class="muted small">Most memos: ${new Date(r.busiestDay.date + 'T00:00:00').toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric' })} (${r.busiestDay.count})</p>` : ''}
    </div>
  </div>`;

  if (photos.length) {
    html += `<h3 class="recap-h">Photos</h3>${attachmentsHtml(photos.slice(0, 12))}`;
  }

  html += `<div class="recap-list-head">
      <h3 class="recap-h">Memos</h3>
      <button class="link-btn" id="sel-all">${state.recapSel.size === memos.length ? 'Select none' : 'Select all'}</button>
    </div>
    <div class="memo-list">${memos.map(m => recapMemoHtml(m, true)).join('')}</div>`;

  $('recap-body').innerHTML = html;
  decorateTags($('recap-body'));
  $('recap-body').querySelectorAll('.memo-body a').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  $('recap-body').querySelectorAll('.memo-body input[type=checkbox]').forEach(cb => { cb.disabled = true; });
  updateShareCount();
}

function updateShareCount() {
  const n = state.recapSel.size;
  $('share-count').textContent = n ? `${n} memo${n === 1 ? '' : 's'} selected` : 'stats only — tick memos to include them';
}

function selectedMemos() {
  return state.recapMemos.filter(m => state.recapSel.has(m.id));
}

function shareTitle() {
  return `Memos recap · ${$('recap-label').textContent}`;
}

// ---- Share as image ----
function wrapLines(ctx, text, maxWidth, maxLines) {
  const lines = [];
  for (const para of text.split('\n')) {
    // CJK characters break anywhere; other text breaks at spaces.
    const tokens = para.match(/[⺀-鿿豈-﫿＀-￯]|[^\s⺀-鿿豈-﫿＀-￯]+|\s+/g) || [''];
    let line = '';
    for (const tok of tokens) {
      const next = line + tok;
      if (ctx.measureText(next).width > maxWidth && line.trim()) {
        lines.push(line.trimEnd());
        line = tok.trimStart();
      } else line = next;
    }
    lines.push(line.trimEnd());
    if (lines.length > maxLines) break;
  }
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  let last = [...out[maxLines - 1]];
  while (last.length && ctx.measureText(last.join('') + ' …').width > maxWidth) last.pop();
  out[maxLines - 1] = last.join('').trimEnd() + ' …';
  return out;
}

function roundRect(ctx, x, y, w, h, r, fill) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

async function drawRecapImage() {
  const r = state.recapStats;
  const W = 1080, H = 1350, P = 72;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const FONT = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif';
  const font = (size, weight = 400) => { ctx.font = `${weight} ${size}px ${FONT}`; };

  ctx.fillStyle = '#f7f6f3'; ctx.fillRect(0, 0, W, H);
  roundRect(ctx, 0, 0, W, 300, 0, '#16a34a');
  ctx.fillStyle = '#ffffff';
  font(40, 600); ctx.fillText('My Memos Recap', P, 120);
  font(64, 700); ctx.fillText($('recap-label').textContent, P, 210);

  // Stat tiles
  const tiles = [[r.memos, 'memos'], [r.activeDays, 'active days'], [r.longestStreak, 'day streak'], [r.photos, 'photos']];
  const tw = (W - P * 2 - 3 * 24) / 4;
  tiles.forEach(([v, l], i) => {
    const x = P + i * (tw + 24);
    roundRect(ctx, x, 250, tw, 160, 24, '#ffffff');
    ctx.fillStyle = '#16a34a'; font(64, 700); ctx.fillText(String(v), x + 28, 340);
    ctx.fillStyle = '#71717a'; font(28); ctx.fillText(l, x + 28, 385);
  });

  let y = 480;
  if ($('share-tags').checked && r.tags.length) {
    ctx.fillStyle = '#27272a'; font(34, 600); ctx.fillText('Top tags', P, y); y += 30;
    let x = P;
    font(32, 500);
    for (const [t, c] of r.tags.slice(0, 8)) {
      const label = `#${t}  ${c}`;
      const w = ctx.measureText(label).width + 44;
      if (x + w > W - P) { x = P; y += 70; }
      if (y > 640) break;
      roundRect(ctx, x, y, w, 56, 28, '#dcfce7');
      ctx.fillStyle = '#166534'; ctx.fillText(label, x + 22, y + 39);
      x += w + 16;
    }
    y += 120;
  }

  // Weekday bars
  ctx.fillStyle = '#27272a'; font(34, 600); ctx.fillText('Busiest days', P, y); y += 24;
  const maxWd = Math.max(1, ...r.weekdays);
  const bw = (W - P * 2) / 7;
  r.weekdays.forEach((n, i) => {
    const h = (n / maxWd) * 100;
    roundRect(ctx, P + i * bw + bw * 0.2, y + 110 - h, bw * 0.6, Math.max(h, 6), 10, n ? '#4ade80' : '#e7e5e4');
    ctx.fillStyle = '#71717a'; font(26); ctx.textAlign = 'center';
    ctx.fillText(WEEKDAYS[i], P + i * bw + bw / 2, y + 150);
    ctx.textAlign = 'left';
  });
  y += 200;

  // Selected memo excerpts
  // Fewer lines each when more memos are picked, so up to three fit.
  const picked = selectedMemos().slice(0, 3);
  const maxLines = [0, 4, 2, 1][picked.length];
  for (const m of picked) {
    font(32);
    const lines = wrapLines(ctx, plainText(m.content) || '(photo)', W - P * 2 - 64, maxLines);
    const h = 60 + lines.length * 42;
    if (y + h > H - 110) break;
    roundRect(ctx, P, y, W - P * 2, h, 24, '#ffffff');
    ctx.fillStyle = '#71717a'; font(24);
    ctx.fillText(new Date(m.created_at).toLocaleDateString('en', { month: 'short', day: 'numeric' }), P + 32, y + 40);
    ctx.fillStyle = '#27272a'; font(32);
    lines.forEach((ln, i) => ctx.fillText(ln, P + 32, y + 84 + i * 42));
    y += h + 16;
  }

  ctx.fillStyle = '#a1a1aa'; font(26);
  ctx.fillText('Made with Memos Lite', P, H - 56);

  return new Promise(res => canvas.toBlob(res, 'image/png'));
}

async function shareImage() {
  if (!state.recapStats) return;
  const blob = await drawRecapImage();
  const file = new File([blob], `memos-recap-${localDateStr(new Date())}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: shareTitle() }); } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Image downloaded');
}

// ---- Share as link ----
function shareUrl(id) {
  return new URL(`share.html?id=${id}`, location.href).href;
}

async function createShareLink() {
  if (!state.recapStats) return;
  const btn = $('share-link');
  btn.disabled = true;
  try {
    const picked = selectedMemos();
    const paths = picked.flatMap(m => m.attachments.map(a => a.path));
    const urls = {};
    if (paths.length) {
      const { data, error } = await db.storage.from(BUCKET).createSignedUrls(paths, SHARE_URL_TTL);
      if (error) throw error;
      for (const d of data) urls[d.path] = d.signedUrl;
    }
    const { start, end } = periodRange(state.recapKind, state.recapOffset);
    const names = $('share-tags').checked;
    const stats = { ...state.recapStats, tags: names ? state.recapStats.tags.slice(0, 10) : [], categories: names ? state.recapStats.categories : [] };
    // Only the categories the shared memos use, so their colors/icons render on the public page.
    const cats = state.cats.filter(c => picked.some(m => categoryFor(m.tags, state.cats) === c))
      .map(({ id, name, icon, color, tags, learned }) => ({ id, name, icon, color, tags, learned }));
    const data = {
      kind: state.recapKind,
      label: $('recap-label').textContent,
      start: start.toISOString(),
      end: end.toISOString(),
      stats,
      cats,
      memos: picked.map(m => ({
        content: m.content,
        tags: m.tags,
        created_at: m.created_at,
        attachments: m.attachments.map(a => ({ name: a.name, type: a.type, url: urls[a.path] })).filter(a => a.url),
      })),
    };
    const { data: row, error } = await db.from('recaps').insert({ title: shareTitle(), data }).select('id').single();
    if (error) throw error;
    showShareResult(shareUrl(row.id));
    loadSharedLinks();
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    btn.disabled = false;
  }
}

function showShareResult(url) {
  const el = $('share-result');
  el.classList.remove('hidden');
  el.innerHTML = `<input readonly value="${escapeHtml(url)}" />
    <button class="btn" data-copy="${escapeHtml(url)}">Copy</button>
    ${navigator.share ? `<button class="btn" data-native="${escapeHtml(url)}">Share…</button>` : ''}`;
  el.querySelector('input').select();
}

async function loadSharedLinks() {
  const { data, error } = await db.from('recaps').select('id, title, created_at').order('created_at', { ascending: false }).limit(20);
  if (error) { $('shared-links').innerHTML = ''; return; }
  $('shared-links').innerHTML = data.length ? `<div class="side-title">Your shared links</div>` + data.map(r => `
    <div class="link-row" data-id="${r.id}">
      <a href="${shareUrl(r.id)}" target="_blank" rel="noopener">${escapeHtml(r.title)}</a>
      <span class="muted small">${relativeTime(r.created_at)}</span>
      <button class="link-btn" data-copy="${shareUrl(r.id)}">Copy</button>
      <button class="link-btn danger-text" data-revoke="${r.id}">Revoke</button>
    </div>`).join('') : '';
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch { toast('Copy failed', true); }
}

function wireRecap() {
  $('recap-kind').addEventListener('click', e => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    $('recap-kind').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    Object.assign(state, { recapKind: b.dataset.kind, recapOffset: 0, recapSel: new Set() });
    $('share-result').classList.add('hidden');
    loadRecap();
  });
  $('recap-prev').addEventListener('click', () => { state.recapOffset--; state.recapSel = new Set(); loadRecap(); });
  $('recap-next').addEventListener('click', () => { if (state.recapOffset < 0) { state.recapOffset++; state.recapSel = new Set(); loadRecap(); } });

  $('recap-body').addEventListener('change', e => {
    if (!e.target.classList.contains('sel')) return;
    const card = e.target.closest('.memo');
    const id = +card.dataset.id;
    e.target.checked ? state.recapSel.add(id) : state.recapSel.delete(id);
    card.classList.toggle('selected', e.target.checked);
    $('sel-all').textContent = state.recapSel.size === state.recapMemos.length ? 'Select none' : 'Select all';
    updateShareCount();
  });
  $('recap-body').addEventListener('click', e => {
    if (e.target.id !== 'sel-all') return;
    const all = state.recapSel.size !== state.recapMemos.length;
    state.recapSel = new Set(all ? state.recapMemos.map(m => m.id) : []);
    renderRecap();
  });

  $('share-image').addEventListener('click', shareImage);
  $('share-link').addEventListener('click', createShareLink);
  $('recap').addEventListener('click', async e => {
    const copy = e.target.closest('[data-copy]');
    if (copy) return copyText(copy.dataset.copy);
    const nat = e.target.closest('[data-native]');
    if (nat) { try { await navigator.share({ url: nat.dataset.native, title: shareTitle() }); } catch {} return; }
    const rev = e.target.closest('[data-revoke]');
    if (rev && confirm('Revoke this link? Anyone who has it will no longer be able to open it.')) {
      const { error } = await db.from('recaps').delete().eq('id', rev.dataset.revoke);
      if (error) toast(error.message, true); else { toast('Link revoked'); loadSharedLinks(); }
    }
  });
}
