// Shared by the app (app.js), the public recap page (share.html) and the
// email recap script (scripts/recap-email.js). Expects `marked` and
// `DOMPurify` as globals.

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const TAG_RE = /(^|\s)#([\p{L}\p{N}_\-\/]+)/gu;
const FENCE_RE = /(```[\s\S]*?(?:```|$))/g;
const INLINE_CODE_RE = /(`[^`\n]*`)/g;
const TASK_RE = /^(\s*(?:[-*+]|\d+\.)\s+)\[( |x|X)\]/gm;

// Apply fn only to text outside fenced and inline code.
function mapOutsideCode(text, fn) {
  return text.split(FENCE_RE).map((part, i) =>
    i % 2 ? part : part.split(INLINE_CODE_RE).map((p, j) => (j % 2 ? p : fn(p))).join('')
  ).join('');
}

function extractTags(text) {
  const tags = new Set();
  mapOutsideCode(text, part => {
    for (const m of part.matchAll(TAG_RE)) tags.add(m[2]);
    return part;
  });
  return [...tags];
}

function renderMarkdown(text) {
  const withTags = mapOutsideCode(text, part =>
    part.replace(TAG_RE, (_, pre, tag) => `${pre}<span class="tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`)
  );
  const html = marked.parse(withTags, { gfm: true, breaks: true });
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}

// Rendered memo body with the leading category tag removed: memos are written
// "#Tennis #FlexTennis ...", and the card header already shows the category.
// Only a tag at the very start is dropped, so mid-sentence tags still read normally.
function renderMemoBody(content, cat) {
  let html = renderMarkdown(content);
  if (!cat) return html;
  const own = [nameTag(cat), ...cat.tags.filter(t => !(cat.learned || []).includes(t)).map(t => t.toLowerCase())];
  html = html.replace(/^(<p>)<span class="tag" data-tag="([^"]*)"[^>]*>[^<]*<\/span>(?:\s|<br\s*\/?>)*/, (m, p, tag) => {
    const t = tag.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return own.includes(t.toLowerCase()) ? p : m;
  });
  return html.replace(/^<p>\s*<\/p>\s*/, '');
}

// Flip the nth "- [ ]" task marker in the raw content (outside fenced code).
function toggleTask(text, n) {
  let count = 0;
  return text.split(FENCE_RE).map((part, i) => {
    if (i % 2) return part;
    return part.replace(TASK_RE, (m, pre, mark) => {
      if (count++ !== n) return m;
      return `${pre}[${mark === ' ' ? 'x' : ' '}]`;
    });
  }).join('');
}

// ---- Batch edits on memo text ----
const TAG_LINE_RE = /^\s*(#[\p{L}\p{N}_\-\/]+\s*)+$/u;
const cleanTag = t => String(t).trim().replace(/^#+/, '');

// Adds #tag to the leading tag line ("#category #tag ..."), or as a new first line.
function addTagToContent(content, tag) {
  tag = cleanTag(tag);
  if (!tag || extractTags(content).some(t => t.toLowerCase() === tag.toLowerCase())) return content;
  const lines = content.split('\n');
  if (TAG_LINE_RE.test(lines[0])) lines[0] = `${lines[0].trimEnd()} #${tag}`;
  else lines.unshift(`#${tag}`);
  return lines.join('\n');
}

// Removes every #tag (case-insensitive, outside code); drops a tag line left empty.
function removeTagFromContent(content, tag) {
  tag = cleanTag(tag);
  if (!tag) return content;
  const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\s)#${esc}(?=\\s|$)`, 'giu');
  const firstWasTags = TAG_LINE_RE.test(content.split('\n')[0]);
  let out = mapOutsideCode(content, part => part.replace(re, '$1'));
  out = out.split('\n').map(l => l.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/, '')).join('\n');
  if (firstWasTags && /^\s*$/.test(out.split('\n')[0])) out = out.split('\n').slice(1).join('\n');
  return out.replace(/^[ \t]+/, '');
}

// One memo from several (already sorted oldest first).
function mergeContents(contents) {
  return contents.map(c => c.trim()).filter(Boolean).join('\n\n---\n\n');
}

// Count "- [ ]" / "- [x]" tasks outside fenced code.
function countTasks(text) {
  let open = 0, done = 0;
  text.split(FENCE_RE).forEach((part, i) => {
    if (i % 2) return;
    for (const m of part.matchAll(TASK_RE)) m[2] === ' ' ? open++ : done++;
  });
  return { open, done };
}

// Plain-text preview: strips Markdown syntax for share images / snippets.
function plainText(text) {
  return text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+\[( |x|X)\]\s*/gm, m => (/\[ \]/.test(m) ? '☐ ' : '☑ '))
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/gm, '')
    .replace(/[*~`]+/g, '')
    .replace(/(^|\s)_+(?=\S)/gm, '$1').replace(/(\S)_+(?=\s|$)/gm, '$1')   // _emphasis_, but keep copy_from_user
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// ---- Categories ----
// Stored in the user's auth metadata as [{ id, name, icon, color, tags: [] }].
// Memos are written "#category #tag": a memo belongs to the category of its
// first category tag, and tags written alongside a category tag are learned
// into that category (see expandCategories).
const CAT_COLORS = {   // key: [light, dark]
  green:  ['#16a34a', '#4ade80'],
  blue:   ['#2563eb', '#60a5fa'],
  orange: ['#ea580c', '#fb923c'],
  purple: ['#9333ea', '#c084fc'],
  pink:   ['#db2777', '#f472b6'],
  red:    ['#dc2626', '#f87171'],
  teal:   ['#0d9488', '#2dd4bf'],
  yellow: ['#a16207', '#facc15'],
  gray:   ['#57534e', '#a8a29e'],
};

// A category's name always counts as one of its tags (spaces ignored), so
// "#TCE" belongs to a category named "TCE" without listing it under Tags.
const nameTag = c => String(c.name || '').replace(/\s+/g, '').toLowerCase();

function categoryForTag(tag, cats) {
  const t = String(tag).toLowerCase();
  return (cats || []).find(c => nameTag(c) === t || c.tags.some(x => x.toLowerCase() === t)) || null;
}

// Tags are in the order they appear in the memo, so the first category tag wins.
function categoryFor(tags, cats) {
  for (const t of tags || []) {
    const c = categoryForTag(t, cats);
    if (c) return c;
  }
  return null;
}

// Add learned tags: any tag that appears in a memo together with a category's
// own tag joins that category (the category it co-occurs with most, ties going
// to list order). Returns new objects; `learned` lists the added tags.
function expandCategories(cats, rows) {
  cats = cats || [];
  const votes = {};   // lower tag -> { catId: count }
  const spelling = {};
  for (const r of rows || []) {
    const cat = categoryFor(r.tags, cats);
    if (!cat) continue;
    for (const t of r.tags) {
      if (categoryForTag(t, cats)) continue;
      const k = t.toLowerCase();
      spelling[k] = spelling[k] || t;
      (votes[k] = votes[k] || {})[cat.id] = (votes[k][cat.id] || 0) + 1;
    }
  }
  const learned = {};
  for (const [k, v] of Object.entries(votes)) {
    const best = cats.reduce((b, c) => ((v[c.id] || 0) > (v[b?.id] || 0) ? c : b), null);
    if (best) (learned[best.id] = learned[best.id] || []).push(spelling[k]);
  }
  return cats.map(c => ({ ...c, tags: [...c.tags, ...(learned[c.id] || [])], learned: learned[c.id] || [] }));
}

function parseTagList(text) {
  return [...new Set(String(text).split(/[\s,，、#]+/).map(t => t.trim()).filter(Boolean))];
}

// ---- Recap ----
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// kind: 'week' (Mon–Sun) | 'month' | 'year'; offset: 0 = current, -1 = previous, ...
function periodRange(kind, offset = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start, end, label;
  if (kind === 'week') {
    start = new Date(d);
    start.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
    end = new Date(start); end.setDate(start.getDate() + 7);
    const last = new Date(end); last.setDate(end.getDate() - 1);
    const fmt = x => x.toLocaleDateString('en', { month: 'short', day: 'numeric' });
    label = `${fmt(start)} – ${fmt(last)}, ${last.getFullYear()}`;
  } else if (kind === 'month') {
    start = new Date(d.getFullYear(), d.getMonth() + offset, 1);
    end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    label = start.toLocaleDateString('en', { month: 'long', year: 'numeric' });
  } else {
    start = new Date(d.getFullYear() + offset, 0, 1);
    end = new Date(start.getFullYear() + 1, 0, 1);
    label = String(start.getFullYear());
  }
  return { start, end, label };
}

function computeRecap(memos, cats = []) {
  const tagCounts = {}, dayCounts = {}, catCounts = {};
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  let photos = 0, files = 0, openTasks = 0, doneTasks = 0;
  for (const m of memos) {
    const d = new Date(m.created_at);
    const k = localDateStr(d);
    dayCounts[k] = (dayCounts[k] || 0) + 1;
    weekdays[(d.getDay() + 6) % 7]++;
    for (const t of m.tags || []) tagCounts[t] = (tagCounts[t] || 0) + 1;
    const cat = categoryFor(m.tags, cats);
    if (cat) catCounts[cat.id] = (catCounts[cat.id] || 0) + 1;
    for (const a of m.attachments || []) (a.type || '').startsWith('image/') ? photos++ : files++;
    const t = countTasks(m.content);
    openTasks += t.open; doneTasks += t.done;
  }
  const days = Object.keys(dayCounts).sort();
  let longestStreak = 0, run = 0, prev = null;
  for (const k of days) {
    const cur = new Date(k + 'T00:00:00');
    run = prev && Math.round((cur - prev) / 86400000) === 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    prev = cur;
  }
  const busiest = days.reduce((b, k) => (!b || dayCounts[k] > dayCounts[b] ? k : b), null);
  return {
    memos: memos.length,
    activeDays: days.length,
    longestStreak,
    photos, files, openTasks, doneTasks,
    tags: Object.entries(tagCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    categories: cats.filter(c => catCounts[c.id])
      .map(c => ({ name: c.name, icon: c.icon, color: c.color, count: catCounts[c.id] }))
      .sort((a, b) => b.count - a.count),
    weekdays,
    busiestDay: busiest ? { date: busiest, count: dayCounts[busiest] } : null,
  };
}

if (typeof module !== 'undefined') {
  module.exports = { escapeHtml, localDateStr, extractTags, renderMarkdown, countTasks, plainText, periodRange, computeRecap, WEEKDAYS,
    CAT_COLORS, categoryFor, categoryForTag, expandCategories, renderMemoBody, toggleTask, parseTagList, mapOutsideCode,
    addTagToContent, removeTagFromContent, mergeContents };
}
