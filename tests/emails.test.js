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

test('recap email: subject, stats, category colors, no leading category tag', () => {
  const memos = [
    { content: '#Tennis #FlexTennis\nRain delay\n- [ ] restring', tags: ['Tennis', 'FlexTennis'], attachments: [], created_at: new Date('2026-12-12T10:00:00').toISOString() },
    { content: 'Plain', tags: [], attachments: [], created_at: new Date('2026-12-10T10:00:00').toISOString() },
  ];
  const mail = recap.buildEmail(memos, new Date('2026-11-30T00:00:00'), new Date('2026-12-14T00:00:00'), {}, CATS);
  assert.equal(mail.subject, '🗒 Memos recap · Nov 30 – Dec 13, 2026');
  assert.equal(mail.count, 2);
  assert.match(mail.html, /border-left:4px solid #16a34a/, 'category edge color');
  assert.match(mail.html, /🎾 Tennis/);
  assert.doesNotMatch(mail.html, /data-tag="Tennis"/, 'leading category tag hidden');
  assert.match(mail.html, /Still open \(1\)/);
  assert.match(mail.text, /2 memos · 2 active days/);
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
