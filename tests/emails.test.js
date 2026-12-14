// Unit tests for the GitHub Action scripts (recap email + reminders).
// Run with TZ=Asia/Taipei (set by `npm test`).
const { test } = require('node:test');
const assert = require('node:assert/strict');

const recap = require('../scripts/recap-email.js');
const rem = require('../scripts/reminders.js');

const CATS = [{ id: 't', name: 'Tennis', icon: '🎾', color: 'green', tags: [], learned: ['FlexTennis'] }];
CATS[0].tags = ['FlexTennis'];

test('recap email is sent every other Sunday from the anchor', () => {
  const on = d => recap.isSendDay(new Date(`${d}T20:00:00`));
  assert.equal(on('2026-12-13'), true);
  assert.equal(on('2026-12-20'), false);
  assert.equal(on('2026-12-27'), true);
  assert.equal(on('2027-01-10'), true);
  assert.equal(on('2026-12-06'), false, 'before the anchor');
});

test('recap catch-up: send once per biweekly slot, even when the run is late', () => {
  const t = s => new Date(`${s}+08:00`);
  assert.equal(recap.lastSendSlot(t('2026-12-13T19:59:00')), null, 'before the first slot');
  assert.equal(recap.lastSendSlot(t('2026-12-14T11:27:00')).toISOString(), t('2026-12-13T20:00:00').toISOString());
  assert.equal(recap.lastSendSlot(t('2026-12-27T20:05:00')).toISOString(), t('2026-12-27T20:00:00').toISOString());
  assert.equal(recap.shouldSend(t('2026-12-13T20:01:00'), null), true, 'on time');
  assert.equal(recap.shouldSend(t('2026-12-14T11:27:00'), null), true, 'GitHub ran it 15h late: still sends');
  assert.equal(recap.shouldSend(t('2026-12-14T11:27:00'), t('2026-12-13T20:01:00')), false, 'already sent for this slot');
  assert.equal(recap.shouldSend(t('2026-12-17T21:00:00'), null), false, 'more than 3 days late: skip');
  assert.equal(recap.shouldSend(t('2026-12-20T20:00:00'), t('2026-12-13T20:01:00')), false, 'off week');
  assert.equal(recap.shouldSend(t('2026-12-27T20:02:00'), t('2026-12-13T20:01:00')), true, 'next slot');
});

test('recap email without AI summary: one line per memo, grouped by category', () => {
  const memos = [
    { id: 1, content: '#Tennis #FlexTennis\nRain delay\n- [ ] restring', tags: ['Tennis', 'FlexTennis'], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() },
    { id: 2, content: 'Plain <b>note</b>', tags: [], attachments: [], created_at: new Date('2026-12-10T10:00:00').toISOString() },
  ];
  const mail = recap.buildEmail(memos, new Date('2026-11-30T00:00:00'), new Date('2026-12-14T00:00:00'), {}, CATS, null);
  assert.equal(mail.subject, '🗒 Memos recap · Nov 30 – Dec 13, 2026');
  assert.equal(mail.count, 2);
  assert.match(mail.html, /🎾 Tennis/);
  assert.match(mail.html, /<li>Rain delay /, 'first real line, tags stripped');
  assert.match(mail.html, /Plain &lt;b&gt;note&lt;\/b&gt;/, 'memo text is escaped');
  assert.doesNotMatch(mail.html, /All memos/, 'no full memo listing anymore');
  assert.match(mail.html, /Still open \(1\)/);
  assert.doesNotMatch(mail.html, /written by Claude/);
});

test('recap email with AI summary: overview and one section per area with counts', () => {
  const memos = [
    { id: 1, content: 'a', tags: [], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() },
  ];
  const summary = { overview: 'A busy <fortnight>.', areas: [
    { area: 'Sports', count: 3, summary: 'You played tennis three times.', highlights: ['Rain delay', 'Won 6-4'] },
    { area: 'Language learning', count: 1, summary: 'French practice.', highlights: [] },
  ] };
  const mail = recap.buildEmail(memos, new Date('2026-11-30T00:00:00'), new Date('2026-12-14T00:00:00'), {}, CATS, summary);
  assert.match(mail.html, /A busy &lt;fortnight&gt;\./, 'summary text escaped');
  assert.match(mail.html, /🏃 Sports[\s\S]*· 3 memos[\s\S]*You played tennis three times\.[\s\S]*<li>Rain delay<\/li><li>Won 6-4<\/li>/);
  assert.match(mail.html, /🗣 Language learning[\s\S]*· 1 memo</);
  assert.doesNotMatch(mail.html, /💼 Work/, 'areas without memos are left out');
  assert.match(mail.html, /Summary written by Claude/);
  assert.match(mail.text, /SPORTS \(3\)\nYou played tennis three times\.\n- Rain delay/);
});

test('reminder isDue: lead time, sent, stale and archived', () => {
  const now = new Date('2026-12-11T08:50:00');
  const at = s => new Date(`2026-12-11T${s}:00`).toISOString();
  assert.equal(rem.isDue({ remind_at: at('09:00'), remind_lead: 15 }, now), true, 'within 15 min lead');
  assert.equal(rem.isDue({ remind_at: at('09:00'), remind_lead: 0 }, now), false, 'not yet');
  assert.equal(rem.isDue({ remind_at: at('08:40'), remind_lead: 0 }, now), true, 'just passed');
  assert.equal(rem.isDue({ remind_at: at('09:00'), remind_lead: 60, reminded_at: at('08:00') }, now), false, 'already sent');
  assert.equal(rem.isDue({ remind_at: new Date('2026-12-10T08:00:00').toISOString(), remind_lead: 0 }, now), false, 'stale (>12h)');
  assert.equal(rem.isDue({ remind_at: at('09:00'), remind_lead: 60, archived: true }, now), false, 'archived');
  assert.equal(rem.isDue({ remind_at: null }, now), false);
});

test('reminder email: subject uses the text, not the tags; relative time', () => {
  const now = new Date('2026-12-11T08:47:00');
  const m = { content: '#Tennis #FlexTennis\nBring 2 cans of balls', tags: ['Tennis', 'FlexTennis'], remind_at: new Date('2026-12-11T09:00:00').toISOString() };
  const mail = rem.buildEmail(m, CATS[0], now);
  assert.equal(mail.subject, '⏰ Bring 2 cans of balls — Fri, Dec 11, 09:00');
  assert.match(mail.html, /in 13 min/);
  assert.match(mail.html, /🎾 Tennis/);
  assert.equal(rem.buildEmail({ ...m, content: '#Tennis' }, CATS[0], now).subject.startsWith('⏰ Tennis — '), true);
});

test('reminder whenText wording', () => {
  const now = new Date('2026-12-11T08:00:00');
  const plus = min => new Date(+now + min * 60000);
  assert.equal(rem.whenText(plus(0), now), 'now');
  assert.equal(rem.whenText(plus(13), now), 'in 13 min');
  assert.equal(rem.whenText(plus(90), now), 'in 1 h 30 min');
  assert.equal(rem.whenText(plus(120), now), 'in 2 h');
  assert.equal(rem.whenText(plus(26 * 60), now), 'in 26 h');
  assert.equal(rem.whenText(plus(3 * 1440), now), 'in 3 days');
  assert.equal(rem.whenText(plus(-5), now), '5 min ago');
});

const sum = require('../scripts/summarize.js');

test('summary prompt: category hints, memo ids, oldest first, plain text', () => {
  const memos = [
    { id: 7, content: '#Tennis #FlexTennis\n**Rain** delay', tags: ['Tennis', 'FlexTennis'], attachments: [{ type: 'image/png', path: 'u1/x.png' }], created_at: new Date('2026-12-12T10:00:00').toISOString() },
    { id: 3, content: 'Vocab: bonjour', tags: [], attachments: [], created_at: new Date('2026-12-10T09:00:00').toISOString() },
  ];
  const p = sum.buildPrompt(memos, CATS, 'Nov 30 – Dec 13, 2026');
  assert.match(p, /Recap period: Nov 30 – Dec 13, 2026/);
  assert.match(p, /🎾 Tennis: #Tennis #FlexTennis/);
  assert.ok(p.indexOf('<memo id="3">') < p.indexOf('<memo id="7">'), 'oldest first');
  assert.match(p, /category: Tennis · tags: #Tennis #FlexTennis · 1 photo\nRain delay/);
  assert.doesNotMatch(p, /u1\/x\.png/, 'no storage paths sent');
});

test('summary normalize: counts from assignments, unassigned memos go to Others, fixed area order', () => {
  const memos = [1, 2, 3, 4].map(id => ({ id }));
  const out = sum.normalize({
    overview: 'o',
    areas: [{ area: 'Work', summary: 'w', highlights: ['a', 'b', 'c', 'd', 'e'] }, { area: 'Sports', summary: 's', highlights: [] }],
    memo_areas: [{ id: 1, area: 'Work' }, { id: 2, area: 'Sports' }, { id: 2, area: 'Work' }, { id: 3, area: 'Sports' }, { id: 99, area: 'Work' }],
  }, memos);
  assert.deepEqual(out.areas.map(a => [a.area, a.count]), [['Sports', 2], ['Work', 1], ['Others', 1]]);
  assert.equal(out.areas.find(a => a.area === 'Work').highlights.length, 4, 'at most 4 highlights');
  assert.equal(out.areas.find(a => a.area === 'Others').summary, '', 'area Claude left out still counted');
});

test('summarize() request: Opus 5.5, structured output, fallbacks; refusal → null', async () => {
  const memos = [{ id: 1, content: 'Ran 5k', tags: [], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() }];
  let req;
  const fake = parsed => ({ beta: { messages: { parse: async r => { req = r; return parsed; } } } });
  const ok = await sum.summarize(memos, [], 'L', fake({ stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
    parsed_output: { overview: 'o', areas: [{ area: 'Sports', summary: 's', highlights: [] }], memo_areas: [{ id: 1, area: 'Sports' }] } }));
  assert.equal(req.model, 'claude-opus-5-5');
  assert.equal(req.fallbacks, 'default');
  assert.deepEqual(req.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(req.output_config.effort, 'medium');
  assert.equal(req.output_config.format.type, 'json_schema');
  assert.equal(req.thinking, undefined, 'thinking param omitted (always on for Opus 5.5)');
  assert.deepEqual(ok.areas, [{ area: 'Sports', count: 1, summary: 's', highlights: [] }]);
  assert.equal(await sum.summarize(memos, [], 'L', fake({ stop_reason: 'refusal', usage: { input_tokens: 1, output_tokens: 0 }, parsed_output: null })), null);
  assert.equal(await sum.summarize([], [], 'L', fake({})), null, 'no memos → no call');
});

test('summary via Claude Code: subscription login, no tools, schema, parsing', async () => {
  const memos = [{ id: 1, content: 'Ran 5k', tags: [], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() }];
  process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
  let call;
  const runner = out => async (args, input, env) => { call = { args, input, env }; return JSON.stringify(out); };
  const good = { is_error: false, num_turns: 1, structured_output: { overview: 'o', areas: [{ area: 'Sports', summary: 's', highlights: ['5k'] }], memo_areas: [{ id: 1, area: 'Sports' }] } };
  const res = await sum.summarizeWithClaudeCode(memos, [], 'L', runner(good));
  delete process.env.ANTHROPIC_API_KEY;

  const arg = k => call.args[call.args.indexOf(k) + 1];
  assert.equal(arg('--model'), 'claude-opus-5-5');
  assert.equal(arg('--tools'), '', 'all tools disabled');
  assert.equal(arg('--output-format'), 'json');
  assert.ok(call.args.includes('-p') && call.args.includes('--no-session-persistence'));
  const schema = JSON.parse(arg('--json-schema'));
  assert.deepEqual(schema.required.sort(), ['areas', 'memo_areas', 'overview']);
  assert.match(call.input, /<memo id="1">/);
  assert.equal(call.env.ANTHROPIC_API_KEY, undefined, 'API key removed so the subscription login is used');
  assert.deepEqual(res.areas, [{ area: 'Sports', count: 1, summary: 's', highlights: ['5k'] }]);

  assert.equal(await sum.summarizeWithClaudeCode(memos, [], 'L', runner({ is_error: true, result: 'limit reached' })), null);
  assert.equal(await sum.summarizeWithClaudeCode(memos, [], 'L', runner({ is_error: false, structured_output: { overview: 1 } })), null, 'invalid shape rejected');
  assert.equal(await sum.summarizeWithClaudeCode(memos, [], 'L', async () => 'not json'), null);
});

test('category pinned to an area: prompt says fixed, and it overrides Claude', () => {
  const cats = [{ id: 'tce', name: 'TCE', icon: '💡', color: 'yellow', tags: [], area: 'Language learning' }];
  const memos = [
    { id: 1, content: '#TCE #PickleBall\nFirst pickleball match', tags: ['TCE', 'PickleBall'], attachments: [], created_at: new Date('2026-12-05T15:00:00').toISOString() },
    { id: 2, content: 'Ran 5k', tags: [], attachments: [], created_at: new Date('2026-12-06T07:00:00').toISOString() },
  ];
  assert.match(sum.buildPrompt(memos, cats, 'L'), /💡 TCE: #TCE · area: Language learning \(fixed\)/);
  const out = sum.normalize({ overview: 'o', areas: [{ area: 'Sports', summary: 's', highlights: [] }],
    memo_areas: [{ id: 1, area: 'Sports' }, { id: 2, area: 'Sports' }] }, memos, cats);
  assert.deepEqual(out.areas.map(a => [a.area, a.count]), [['Sports', 1], ['Language learning', 1]]);
});

test('recap email has no photos, and says "1 photo"', () => {
  const memos = [{ id: 1, content: 'pic', tags: [], attachments: [{ path: 'u1/a.png', name: 'a.png', type: 'image/png' }], created_at: new Date('2026-12-12T10:00:00').toISOString() }];
  const mail = recap.buildEmail(memos, new Date('2026-11-30T00:00:00'), new Date('2026-12-14T00:00:00'), { 'u1/a.png': 'https://x/a.png' }, [], null);
  assert.doesNotMatch(mail.html, /<img/);
  assert.match(mail.html, />1<\/div><div[^>]*>photo<\/div>/);
});

test('recap email text has no template leftovers ("}", "${", "undefined")', () => {
  const memos = [{ id: 1, content: '- [ ] task\nbody', tags: [], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() }];
  const summary = { overview: 'o', areas: [{ area: 'Others', count: 1, summary: 's', highlights: ['h'] }] };
  for (const [s, m] of [[null, memos], [summary, memos], [null, []]]) {
    const html = recap.buildEmail(m, new Date('2026-11-30T00:00:00'), new Date('2026-12-14T00:00:00'), {}, [], s).html;
    const visible = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(visible, /[{}]|\$\{|undefined|null/, `stray template text in: ${visible.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
});
