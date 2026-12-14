// Browser smoke test: loads the real docs/ pages in headless Chrome with a fake
// Supabase (tests/fake-supabase.js) and checks the main flows render and write
// what they should. Skips if Chrome isn't installed (set CHROME_PATH to override).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

const DOCS = path.join(__dirname, '..', 'docs');
const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium',
].find(p => p && fs.existsSync(p));

const FAKE_JS = fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// Fixed "now" inside the page: Wed 2026-12-09 15:30 Taipei.
const NOW = new Date('2026-12-09T15:30:00+08:00').getTime();
const at = (day, hh, mm = 0) => new Date(`2026-12-${String(day).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+08:00`).toISOString();
const memo = (id, content, tags, created_at, extra = {}) =>
  ({ id, content, tags, created_at, updated_at: created_at, attachments: [], archived: false, pinned: false, remind_at: null, remind_lead: 60, reminded_at: null, ...extra });

const DATA = {
  categories: [
    { id: 'nba', name: 'NBA', icon: '🏀', color: 'orange', tags: [] },
    { id: 'tennis', name: 'Tennis', icon: '🎾', color: 'green', tags: [] },
  ],
  memos: [
    memo(1, '#Tennis #FlexTennis\nPlay-off suspended due to rain', ['Tennis', 'FlexTennis'], at(9, 14, 20)),
    memo(2, '#NBA #NBACup\nSpurs win the NBA Cup', ['NBA', 'NBACup'], at(9, 14, 40)),
    memo(3, 'Weekend #羽球 game\n- [ ] book court', ['羽球'], at(8, 21, 5)),
    memo(4, 'Grocery list', [], at(7, 8, 10), { pinned: true }),
    memo(5, 'Renew library books', [], at(9, 15, 0), { remind_at: at(11, 9), remind_lead: 60 }),
    memo(6, 'Call the coach', [], at(9, 10, 0), { remind_at: at(9, 15, 0), remind_lead: 0 }),   // reminder time already passed
  ],
};

let server, browser, base;

before(async () => {
  if (!CHROME) return;
  server = http.createServer((req, res) => {
    const file = path.join(DOCS, decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html')));
    if (!file.startsWith(DOCS) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  // puppeteer-core is ESM-only; load it from scripts/node_modules.
  const entry = require('../scripts/node_modules/puppeteer-core/package.json').exports['.'].import;
  const { default: puppeteer } = await import(path.join(__dirname, '../scripts/node_modules/puppeteer-core', entry));
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

// Opens a page with the fake backend; collects console errors and page errors.
async function open(url, fake = DATA, viewport = { width: 1100, height: 900 }) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  await page.emulateTimezone('Asia/Taipei');   // same results on a UTC CI runner
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.evaluateOnNewDocument((fakeData, now) => {
    window.__FAKE = fakeData;
    const RealDate = Date;
    let offset = now - RealDate.now();
    window.__advance = ms => { offset += ms; };   // move the page's clock forward
    // Freeze "today" so week/day headers are deterministic.
    // eslint-disable-next-line no-global-assign
    Date = class extends RealDate {
      constructor(...a) { super(...(a.length ? a : [RealDate.now() + offset])); }
      static now() { return RealDate.now() + offset; }
    };
  }, fake, NOW);
  await page.setRequestInterception(true);
  page.on('request', r => {
    if (r.url().includes('@supabase/supabase-js')) return r.respond({ contentType: 'text/javascript', body: FAKE_JS });
    r.continue();
  });
  await page.goto(base + url, { waitUntil: 'networkidle0' });
  return { page, errors };
}

const skip = !CHROME && 'Chrome not found (set CHROME_PATH)';

test('login screen when signed out', { skip }, async () => {
  const { page, errors } = await open('index.html', { ...DATA, loggedIn: false });
  assert.equal(await page.$eval('#login-view', el => el.classList.contains('hidden')), false);
  assert.equal(await page.$eval('#app-view', el => el.classList.contains('hidden')), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('week view: day groups, categories, hidden category tag, upcoming, pinned', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('.day[data-day="2026-12-09"]');
  const info = await page.evaluate(() => ({
    week: document.getElementById('week-label').textContent.replace(/\s+/g, ' ').trim(),
    days: [...document.querySelectorAll('.day[data-day]')].map(d => d.dataset.day),
    todayHead: document.querySelector('.day[data-day="2026-12-09"] .day-head').textContent,
    badges: [...document.querySelectorAll('.day[data-day="2026-12-09"] .cat-badge')].map(b => b.textContent.trim()),
    tennisBody: document.querySelector('.memo[data-id="1"] .memo-body').innerHTML,
    subTags: [...document.querySelectorAll('#cat-list .sub-tags .tag-btn')].map(b => b.dataset.tag),
    unsorted: [...document.querySelectorAll('#tag-list .tag-btn')].map(b => b.dataset.tag),
    sections: [...document.querySelectorAll('.memo-list > section .day-head span:first-child')].map(s => s.textContent.trim()),
    reminder: document.querySelector('.memo[data-id="5"] .remind-pill')?.textContent.trim(),
    // Cards inside a day group show only the time (the header has the date).
    dayTimes: [...document.querySelectorAll('.day[data-day] .memo-head time')].map(t => t.textContent.trim()),
  }));
  for (const t of info.dayTimes) assert.match(t, /^\d\d:\d\d$/, `day card shows "${t}" instead of just the time`);
  assert.match(info.week, /This week Dec 7 – Dec 13, 2026/);
  assert.deepEqual(info.days, ['2026-12-09', '2026-12-08', '2026-12-07'], 'today back to Monday, no future days');
  assert.match(info.todayHead, /Today/);
  assert.deepEqual(info.badges, ['🏀 NBA', '🎾 Tennis']);
  assert.doesNotMatch(info.tennisBody, /data-tag="Tennis"/, 'leading category tag hidden');
  assert.match(info.tennisBody, /data-tag="FlexTennis"/, 'sub-tag kept');
  assert.deepEqual(info.subTags.sort(), ['FlexTennis', 'NBACup'], 'learned sub-tags nest under categories');
  assert.deepEqual(info.unsorted, ['羽球']);
  // Filtering by a categorized tag: the chip uses the category color like the sidebar's selected tag.
  await page.evaluate(() => setFilter({ tag: 'FlexTennis' }));
  await page.waitForSelector('.chip.filter-tag');
  const chip = await page.$eval('.chip.filter-tag', el => ({ solid: el.classList.contains('solid'), bg: getComputedStyle(el).backgroundColor }));
  const side = await page.$eval('#cat-list .sub-tag.active .sub-chip', el => getComputedStyle(el).backgroundColor);
  assert.ok(chip.solid, 'categorized tag chip is solid');
  assert.equal(chip.bg, side, 'filter chip color matches the selected sidebar tag');
  assert.equal(info.sections[0], '⏰ Upcoming');
  assert.equal(info.sections[1], '📌 Pinned');
  assert.match(info.reminder, /Fri, Dec 11, 09:00/);
  await page.evaluate(() => setFilter({ tag: null }));   // back to the week view
  await page.waitForSelector('.upcoming-day');
  const upcomingIds = await page.$$eval('.upcoming-day .memo', els => els.map(e => +e.dataset.id));
  assert.deepEqual(upcomingIds, [5], `a reminder whose time has passed is not "upcoming" (got ${JSON.stringify(upcomingIds)})`);
  assert.ok(await page.$('.day[data-day="2026-12-09"] .memo[data-id="6"] .remind-pill.past'), 'past reminder sits in its day, marked past');
  assert.deepEqual(errors, []);
  await page.close();
});

test('categories changed on another device show up (live user, not the cached session)', { skip }, async () => {
  const data = { ...DATA, memos: [...DATA.memos, memo(9, '#SideProject #memos\nCreate note record system', ['SideProject', 'memos'], at(9, 16, 22))],
    serverCategories: [...DATA.categories, { id: 'side', name: 'SideProject', icon: '💡', color: 'purple', tags: [] }] };
  const { page, errors } = await open('index.html', data);
  await page.waitForFunction(() => document.querySelector('.memo[data-id="9"] .cat-badge'));
  assert.equal(await page.$eval('.memo[data-id="9"] .cat-badge', el => el.textContent.trim()), '💡 SideProject');
  assert.deepEqual(errors, []);
  await page.close();
});

test('returning to the app after 30s+ picks up memos and categories from another device', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('.day[data-day="2026-12-09"]');
  const setHidden = h => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, h);

  // Short trip away (< 30s): no reload.
  await setHidden(true);
  await page.evaluate(() => window.__advance(10_000));
  await page.evaluate(() => window.__FAKE.memos.push({ id: 20, content: 'early bird', tags: [], created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(), attachments: [], archived: false, pinned: false, remind_at: null, remind_lead: 60, reminded_at: null }));
  await setHidden(false);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await page.$('.memo[data-id="20"]'), null, 'no reload after a short switch');

  // Long trip away: the other device adds a memo and a category meanwhile.
  await setHidden(true);
  await page.evaluate(() => {
    window.__advance(60_000);
    window.__FAKE.memos.push({ id: 21, content: '#SideProject #memos\nWritten on the Mac', tags: ['SideProject', 'memos'],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), attachments: [], archived: false, pinned: false,
      remind_at: null, remind_lead: 60, reminded_at: null });
    window.__FAKE.serverCategories = [...window.__FAKE.categories, { id: 'side', name: 'SideProject', icon: '💡', color: 'purple', tags: [] }];
  });
  await setHidden(false);
  await page.waitForSelector('.memo[data-id="21"] .cat-badge', { timeout: 5000 });
  assert.equal(await page.$eval('.memo[data-id="21"] .cat-badge', el => el.textContent.trim()), '💡 SideProject');
  assert.ok(await page.$('.memo[data-id="20"]'), 'earlier memo appears too');
  assert.ok(await page.$('#cat-list [data-cat="side"]'), 'new category in the sidebar');
  assert.deepEqual(errors, []);
  await page.close();
});

test('saving a memo writes content, tags, reminder and backdate', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('#compose-text');
  await page.type('#compose-text', '#Tennis new drill idea');
  assert.match(await page.$eval('#compose-cat', el => el.textContent), /Tennis/, 'live category preview');
  await page.click('#compose-remind-btn');
  await page.click('#compose-save');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'insert'));
  const insert = await page.evaluate(() => window.__WRITES.find(w => w.op === 'insert').row);
  assert.equal(insert.content, '#Tennis new drill idea');
  assert.deepEqual(insert.tags, ['Tennis']);
  assert.equal(new Date(insert.remind_at).toISOString(), new Date('2026-12-10T09:00:00+08:00').toISOString(), 'default reminder: tomorrow 09:00');
  assert.equal(insert.remind_lead, 60);
  assert.equal(insert.created_at, undefined, 'not backdated');

  // Backdate via ＋ on Monday's header.
  await page.click('.day[data-day="2026-12-07"] .day-add');
  assert.match(await page.$eval('#compose-save', el => el.textContent), /Save to Dec 7/);
  await page.type('#compose-text', 'catch-up note');
  await page.click('#compose-save');
  await page.waitForFunction(() => window.__WRITES.filter(w => w.op === 'insert').length === 2);
  const second = await page.evaluate(() => window.__WRITES.filter(w => w.op === 'insert')[1].row);
  assert.equal(new Date(second.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }), '2026-12-07');
  assert.equal(second.updated_at, second.created_at, 'backdated memo is not shown as edited');
  assert.deepEqual(errors, []);
  await page.close();
});

test('ticking a task updates the memo text', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('.memo[data-id="3"] input[type=checkbox]');
  await page.click('.memo[data-id="3"] input[type=checkbox]');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'update'));
  const upd = await page.evaluate(() => window.__WRITES.find(w => w.op === 'update').patch);
  assert.equal(upd.content, 'Weekend #羽球 game\n- [x] book court');
  assert.deepEqual(errors, []);
  await page.close();
});

test('Manage: pin a category to a recap area', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('#cat-manage');
  await page.click('#cat-manage');
  await page.waitForSelector('.cat-row .cat-area-in');
  await page.select('.cat-row[data-idx="1"] .cat-area-in', 'Sports');   // Tennis
  await page.click('#cat-save');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'updateUser'));
  const cats = await page.evaluate(() => window.__WRITES.find(w => w.op === 'updateUser').data.categories);
  assert.equal(cats.find(c => c.id === 'tennis').area, 'Sports');
  assert.equal('area' in cats.find(c => c.id === 'nba'), false, 'Auto stores no area');
  assert.deepEqual(errors, []);
  await page.close();
});

test('one-tap assign adds an unsorted tag to a category', { skip }, async () => {
  const data = { ...DATA, memos: [...DATA.memos, memo(9, '#TennisClub social', ['TennisClub'], at(9, 9))] };
  const { page, errors } = await open('index.html', data);
  await page.waitForSelector('#tag-list .assign-sug');
  await page.click('#tag-list .assign-sug[data-assign-tag="TennisClub"]');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'updateUser'));
  const cats = await page.evaluate(() => window.__WRITES.find(w => w.op === 'updateUser').data.categories);
  assert.deepEqual(cats.find(c => c.id === 'tennis').tags, ['TennisClub']);
  assert.deepEqual(errors, []);
  await page.close();
});

test('batch: select a day, archive; select all matching a tag, add/remove tag, move, merge', { skip }, async () => {
  const data = JSON.parse(JSON.stringify({ ...DATA, memos: [...DATA.memos,
    memo(30, '#SideProject #TechNews\nAI news', ['SideProject', 'TechNews'], at(4, 9)),
    memo(31, '#TechNews\nChip news', ['TechNews'], at(1, 9)),
    memo(32, 'Fed news #TechNews', ['TechNews'], at(9, 9, 30)),
  ] }));
  const { page, errors } = await open('index.html', data);
  const writes = () => page.evaluate(() => window.__WRITES.filter(w => w.op));
  const answer = async value => {   // fill the batch dialog
    await page.waitForSelector('#batch-dialog[open]');
    await page.$eval('#bd-input', (el, v) => { el.value = v; }, value);
    await page.click('#bd-form button[type=submit]');
  };
  page.on('dialog', d => d.accept());   // confirm() for merge

  // 1. Select Tuesday via "Select day" and archive it.
  await page.waitForSelector('#sel-start');
  await page.click('#sel-start');
  await page.click('[data-sel-day="2026-12-08"]');
  assert.match(await page.$eval('.bb-count', el => el.textContent), /^1 selected$/);
  await page.click('[data-batch="archive"]');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'update' && w.patch.archived === true));
  let w = (await writes()).find(x => x.patch?.archived === true);
  assert.deepEqual(w.ids, [3], 'Tuesday held only the badminton memo');

  // 2. Filter by #TechNews, select all matching (incl. ones outside this week), add a tag.
  // (in select mode a tap selects, so set the filter the way the sidebar does)
  await page.evaluate(() => setFilter({ tag: 'TechNews' }));
  assert.equal(await page.$eval('.chip.filter-tag', el => el.classList.contains('solid')), false, 'uncategorized tag chip stays default');
  await page.waitForSelector('#sel-all-matching');
  await page.click('#sel-all-matching');
  await page.waitForFunction(() => state.sel.size === 3);
  await page.click('[data-batch="addtag"]');
  await answer('Reading');
  await page.waitForFunction(() => window.__WRITES.filter(w => w.op === 'update' && w.patch.content?.includes('#Reading')).length === 3);
  const tagged = Object.fromEntries((await writes()).filter(x => x.patch?.content?.includes('#Reading')).map(x => [x.ids[0], x.patch.content]));
  assert.equal(tagged[30], '#SideProject #TechNews #Reading\nAI news');
  assert.equal(tagged[31], '#TechNews #Reading\nChip news');
  assert.equal(tagged[32], '#Reading\nFed news #TechNews');

  // 3. Remove the tag again from the same (kept) selection.
  await page.waitForFunction(() => state.sel.size === 3 && !document.querySelector('#batch-dialog[open]'));
  await page.click('[data-batch="removetag"]');
  await answer('Reading');
  await page.waitForFunction(() => window.__WRITES.filter(w => w.op === 'update' && w.patch.content && !w.patch.content.includes('#Reading')).length >= 3);

  // 4. Move them to Dec 1, keeping each time of day.
  await page.click('[data-batch="move"]');
  await answer('2026-12-01');
  await page.waitForFunction(() => window.__WRITES.filter(w => w.patch?.created_at).length === 3);
  const moved = (await writes()).filter(x => x.patch?.created_at);
  for (const x of moved) assert.equal(new Date(x.patch.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }), '2026-12-01');
  assert.equal(new Date(moved.find(x => x.ids[0] === 32).patch.created_at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' }), '09:30:00');

  // 5. Still in select mode (selection cleared after the move): select all matching again and merge.
  await page.waitForFunction(() => state.selecting && state.sel.size === 0 && document.getElementById('sel-all-matching'));
  await page.click('#sel-all-matching');
  await page.waitForFunction(() => state.sel.size === 3);
  await page.click('[data-batch="merge"]');
  await page.waitForFunction(() => window.__WRITES.some(w => w.op === 'delete'));
  const del = (await writes()).find(x => x.op === 'delete');
  assert.equal(del.ids.length, 2, 'two merged into the oldest');
  const merged = (await writes()).filter(x => x.op === 'update' && x.patch.content?.includes('---')).pop();
  assert.equal(merged.patch.content.split('\n\n---\n\n').length, 3);
  assert.deepEqual(errors, []);
  await page.close();
});

test('photos: one photo keeps its shape; tap opens the in-page viewer (no new tab), zoom, next, close', { skip }, async () => {
  const img = (path, name) => ({ path, name, type: 'image/png' });
  const data = { ...DATA, memos: [...DATA.memos,
    memo(40, 'One wide screenshot', [], at(9, 10), { attachments: [img('u1/big-wide.png', 'wide.png')] }),
    memo(41, 'Two photos', [], at(9, 11), { attachments: [img('u1/a.png', 'a.png'), img('u1/big-b.png', 'b.png')] }),
  ] };
  const { page, errors } = await open('index.html', data);
  await page.waitForSelector('.memo[data-id="40"] img');
  await page.waitForFunction(() => document.querySelector('.memo[data-id="40"] img').complete);
  const one = await page.$eval('.memo[data-id="40"] .attachments', el => {
    const r = el.querySelector('img').getBoundingClientRect();
    return { single: el.classList.contains('one-photo'), ratio: r.width / r.height };
  });
  assert.ok(one.single, 'single photo layout');
  assert.ok(Math.abs(one.ratio - 1.5) < 0.05, `single photo keeps 3:2 shape (got ${one.ratio.toFixed(2)})`);
  assert.equal(await page.$eval('.memo[data-id="41"] .attachments', el => el.classList.contains('one-photo')), false);

  const tabsBefore = (await browser.pages()).length;
  await page.click('.memo[data-id="41"] .att:nth-child(2) a.img-link');
  await page.waitForSelector('.lb:not(.hidden)');
  assert.equal((await browser.pages()).length, tabsBefore, 'no new tab opened');
  assert.equal(await page.$eval('.lb-count', el => el.textContent), '2 / 2');
  assert.match(await page.$eval('.lb-img', el => el.src), /big-b/);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.$eval('.lb-count', el => el.textContent), '1 / 2');
  await page.keyboard.press('ArrowLeft');

  // Tap the photo to zoom to full size, tap again to fit.
  await page.waitForFunction(() => document.querySelector('.lb-img').complete && document.querySelector('.lb-img').naturalWidth === 2400);
  await page.click('.lb-img');
  assert.ok(await page.$eval('.lb', el => el.classList.contains('zoomed')), 'zoomed in');
  assert.equal(await page.$eval('.lb-img', el => Math.round(el.getBoundingClientRect().width)), 2400, 'shown at real size');
  await page.click('.lb-img');
  assert.equal(await page.$eval('.lb', el => el.classList.contains('zoomed')), false, 'zoomed out');

  await page.keyboard.press('Escape');
  await page.waitForSelector('.lb.hidden');
  assert.equal(await page.evaluate(() => document.body.classList.contains('lb-open')), false, 'page scroll restored');

  // In select mode a photo tap selects the memo instead.
  await page.click('#sel-start');
  await page.click('.memo[data-id="40"] a.img-link');
  assert.ok(await page.evaluate(() => state.sel.has(40)), 'photo tap selects in select mode');
  assert.ok(await page.$eval('.lb', el => el.classList.contains('hidden')), 'viewer stays closed');
  assert.deepEqual(errors, []);
  await page.close();
});

test('recap view renders stats and categories', { skip }, async () => {
  const { page, errors } = await open('index.html');
  await page.waitForSelector('[data-view=recap]');
  await page.click('[data-view=recap]');
  await page.waitForSelector('#recap-body .stat');
  const r = await page.evaluate(() => ({
    label: document.getElementById('recap-label').textContent,
    stats: [...document.querySelectorAll('#recap-body .stat')].map(s => s.innerText.replace(/\s+/g, ' ').trim()),
    cats: [...document.querySelectorAll('#recap-body .recap-card')].some(c => /Categories/.test(c.textContent)),
  }));
  assert.equal(r.label, 'Dec 7 – Dec 13, 2026');
  assert.equal(r.stats[0], '6 memos');
  assert.ok(r.cats, 'category breakdown shown');
  assert.deepEqual(errors, []);
  await page.close();
});

test('phone width: no horizontal overflow, 16px inputs (no iOS zoom)', { skip }, async () => {
  const { page, errors } = await open('index.html', DATA, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.waitForSelector('.day');
  const m = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    vw: innerWidth,
    fonts: [...document.querySelectorAll('#search, #compose-text')].map(el => parseFloat(getComputedStyle(el).fontSize)),
  }));
  assert.ok(m.scroll <= m.vw, `page is ${m.scroll}px wide on a ${m.vw}px screen`);
  for (const f of m.fonts) assert.ok(f >= 16, `input font ${f}px < 16px triggers iOS zoom`);
  assert.deepEqual(errors, []);
  await page.close();
});

test('shared recap page renders a snapshot', { skip }, async () => {
  const sharedRecap = {
    title: 'Memos recap · Dec 7 – 13, 2026',
    created_at: at(9, 12),
    data: {
      label: 'Dec 7 – 13, 2026',
      stats: { memos: 4, activeDays: 3, longestStreak: 3, photos: 0, tags: [['FlexTennis', 1]], weekdays: [1, 1, 2, 0, 0, 0, 0], categories: [{ name: 'Tennis', icon: '🎾', color: 'green', count: 1 }] },
      cats: [{ id: 'tennis', name: 'Tennis', icon: '🎾', color: 'green', tags: ['FlexTennis'], learned: ['FlexTennis'] }],
      memos: [{ content: '#Tennis #FlexTennis\nRain delay', tags: ['Tennis', 'FlexTennis'], created_at: at(9, 14), attachments: [] }],
    },
  };
  const { page, errors } = await open('share.html?id=11111111-2222-3333-4444-555555555555', { ...DATA, sharedRecap });
  await page.waitForSelector('.share-hero');
  const s = await page.evaluate(() => ({
    h1: document.querySelector('.share-hero h1').textContent,
    badge: document.querySelector('.memo .cat-badge')?.textContent.trim(),
    body: document.querySelector('.memo .memo-body').innerHTML,
  }));
  assert.equal(s.h1, 'Dec 7 – 13, 2026');
  assert.equal(s.badge, '🎾 Tennis');
  assert.doesNotMatch(s.body, /data-tag="Tennis"/);
  assert.deepEqual(errors, []);
  await page.close();
});
