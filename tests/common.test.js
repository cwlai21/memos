// Unit tests for docs/common.js — the logic shared by the app, share page and emails.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { marked } = require('../scripts/node_modules/marked');

globalThis.marked = marked;
globalThis.DOMPurify = { sanitize: h => h };
const c = require('../docs/common.js');

const CATS = [
  { id: 'misc', name: 'Misc', icon: '📝', color: 'gray', tags: [] },
  { id: 'nba', name: 'NBA', icon: '🏀', color: 'orange', tags: [] },
  { id: 'tennis', name: 'Tennis', icon: '🎾', color: 'green', tags: ['網球'] },
  { id: 'read', name: 'Reading List', icon: '📚', color: 'blue', tags: [] },
];

test('extractTags: Chinese tags, order kept, code and URLs ignored', () => {
  const text = '#Tennis #讀書/筆記 x\nsee https://x.com/#anchor and `#inline`\n```\n#fenced\n```\nend #todo';
  assert.deepEqual(c.extractTags(text), ['Tennis', '讀書/筆記', 'todo']);
  assert.deepEqual(c.extractTags('# Heading only'), []);
  assert.deepEqual(c.extractTags('#a #a #b'), ['a', 'b']);
});

test('parseTagList splits on spaces, commas, 、 and strips #', () => {
  assert.deepEqual(c.parseTagList('#tennis, 網球、 FlexTennis  tennis'), ['tennis', '網球', 'FlexTennis']);
  assert.deepEqual(c.parseTagList('   '), []);
});

test('categoryForTag: name counts as a tag, case and spaces ignored, aliases work', () => {
  assert.equal(c.categoryForTag('nba', CATS).id, 'nba');
  assert.equal(c.categoryForTag('ReadingList', CATS).id, 'read');
  assert.equal(c.categoryForTag('網球', CATS).id, 'tennis');
  assert.equal(c.categoryForTag('Golf', CATS), null);
});

test('categoryFor: the first category tag in the memo wins', () => {
  assert.equal(c.categoryFor(['NBA', 'Tennis'], CATS).id, 'nba');
  assert.equal(c.categoryFor(['Tennis', 'NBA'], CATS).id, 'tennis');
  assert.equal(c.categoryFor(['Hiking'], CATS), null);
  assert.equal(c.categoryFor([], CATS), null);
});

test('expandCategories learns tags written next to a category tag (majority vote)', () => {
  const rows = [
    { tags: ['Tennis', 'FlexTennis'] },
    { tags: ['FlexTennis'] },              // alone: no vote
    { tags: ['NBA', 'Spurs'] },
    { tags: ['NBA', 'Shared'] },
    { tags: ['Tennis', 'Shared'] },
    { tags: ['Tennis', 'Shared'] },        // Shared: Tennis 2 vs NBA 1
    { tags: ['NBA', 'Tennis'] },           // both are categories: nothing learned
  ];
  const ex = c.expandCategories(CATS, rows);
  const byId = Object.fromEntries(ex.map(x => [x.id, x]));
  assert.deepEqual(byId.tennis.learned.sort(), ['FlexTennis', 'Shared']);
  assert.deepEqual(byId.nba.learned, ['Spurs']);
  assert.deepEqual(byId.misc.learned, []);
  assert.equal(c.categoryFor(['FlexTennis'], ex).id, 'tennis');
  // Saved definitions are not mutated.
  assert.deepEqual(CATS[2].tags, ['網球']);
});

test('renderMemoBody hides only a leading category tag', () => {
  const ex = c.expandCategories(CATS, [{ tags: ['Tennis', 'FlexTennis'] }]);
  const body = s => c.renderMemoBody(s, c.categoryFor(c.extractTags(s), ex)).trim();

  assert.equal(body('#NBA\nSpurs win'), '<p>Spurs win</p>');
  assert.match(body('#Tennis #FlexTennis\nRain delay'), /^<p><span class="tag" data-tag="FlexTennis">#FlexTennis<\/span><br>Rain delay<\/p>$/);
  assert.match(body('#網球 lesson'), /^<p>lesson<\/p>$/, 'alias tags count as the category tag');
  assert.match(body('#FlexTennis moved'), /data-tag="FlexTennis"/, 'a learned tag is a sub-tag, so it stays');
  assert.match(body('Played #Tennis today'), /Played <span class="tag" data-tag="Tennis">/, 'mid-sentence tag stays');
  assert.equal(body('#Tennis'), '');
  assert.equal(c.renderMemoBody('No tags', null).trim(), '<p>No tags</p>');
});

test('renderMarkdown wraps tags in clickable spans but not inside code', () => {
  const html = c.renderMarkdown('#a and `#b`');
  assert.match(html, /<span class="tag" data-tag="a">#a<\/span>/);
  assert.match(html, /<code>#b<\/code>/);
});

test('toggleTask flips the nth task outside code blocks', () => {
  const t = '- [ ] one\n```\n- [ ] not a task\n```\n- [x] two\n1. [ ] three';
  assert.equal(c.toggleTask(t, 0), t.replace('- [ ] one', '- [x] one'));
  assert.equal(c.toggleTask(t, 1), t.replace('- [x] two', '- [ ] two'));
  assert.equal(c.toggleTask(t, 2), t.replace('1. [ ] three', '1. [x] three'));
  assert.equal(c.toggleTask(t, 9), t);
});

test('countTasks and plainText', () => {
  assert.deepEqual(c.countTasks('- [ ] a\n- [x] b\n- [X] c\n```\n- [ ] d\n```'), { open: 1, done: 2 });
  assert.equal(c.plainText('# Title\n**bold** [link](http://x)\n- [ ] task\n- [x] done'), 'Title\nbold link\n☐ task\n☑ done');
  assert.equal(c.plainText('use copy_from_user and _emphasis_ or __strong__'), 'use copy_from_user and emphasis or strong');
});

test('periodRange: weeks start Monday, months and years, offsets', () => {
  const wed = new Date(2026, 11, 9, 15, 0);   // Wed Dec 9 2026
  const w = c.periodRange('week', 0, wed);
  assert.equal(c.localDateStr(w.start), '2026-12-07');
  assert.equal(c.localDateStr(w.end), '2026-12-14');
  assert.equal(c.localDateStr(c.periodRange('week', -1, wed).start), '2026-11-30');
  const sun = new Date(2026, 11, 13, 23, 0);  // Sunday stays in the same week
  assert.equal(c.localDateStr(c.periodRange('week', 0, sun).start), '2026-12-07');
  const m = c.periodRange('month', -1, wed);
  assert.equal(c.localDateStr(m.start), '2026-11-01');
  assert.equal(m.label, 'November 2026');
  assert.equal(c.periodRange('year', 0, wed).label, '2026');
});

test('computeRecap: counts, streak, busiest day, weekdays, categories', () => {
  const at = (d, h = 10) => new Date(2026, 11, d, h).toISOString();
  const memos = [
    { created_at: at(7), tags: ['Tennis'], content: '- [ ] a\n- [x] b', attachments: [{ type: 'image/png' }] },
    { created_at: at(8), tags: ['NBA'], content: 'x', attachments: [{ type: 'application/pdf' }] },
    { created_at: at(8, 20), tags: ['Tennis', 'NBA'], content: 'y', attachments: [] },
    { created_at: at(10), tags: [], content: 'z', attachments: [] },
  ];
  const r = c.computeRecap(memos, CATS);
  assert.equal(r.memos, 4);
  assert.equal(r.activeDays, 3);
  assert.equal(r.longestStreak, 2);
  assert.equal(r.photos, 1);
  assert.equal(r.files, 1);
  assert.deepEqual([r.openTasks, r.doneTasks], [1, 1]);
  assert.deepEqual(r.busiestDay, { date: '2026-12-08', count: 2 });
  assert.deepEqual(r.weekdays, [1, 2, 0, 1, 0, 0, 0]);
  assert.deepEqual(r.categories.map(x => [x.name, x.count]), [['Tennis', 2], ['NBA', 1]]);
  assert.deepEqual(r.tags[0], ['NBA', 2]);
});

test('batch text edits: add/remove tag on the tag line, merge', () => {
  assert.equal(c.addTagToContent('#SideProject #memos\nCreate note', 'TechNews'), '#SideProject #memos #TechNews\nCreate note');
  assert.equal(c.addTagToContent('Plain text', '#TechNews'), '#TechNews\nPlain text');
  assert.equal(c.addTagToContent('#technews hi', 'TechNews'), '#technews hi', 'already tagged (any case)');
  assert.equal(c.removeTagFromContent('#SideProject #TechNews #memos\nbody #TechNews here', 'TechNews'), '#SideProject #memos\nbody here');
  assert.equal(c.removeTagFromContent('#TechNews\nbody', 'technews'), 'body', 'empty tag line dropped');
  assert.equal(c.removeTagFromContent('x `#TechNews` #TechNews', 'TechNews'), 'x `#TechNews`', 'code untouched');
  assert.equal(c.removeTagFromContent('#TechNewsDaily #TechNews', 'TechNews'), '#TechNewsDaily', 'longer tags untouched');
  assert.equal(c.mergeContents(['a\n', '', ' b']), 'a\n\n---\n\nb');
});
