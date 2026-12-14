// ---- Reminders: remind_at / remind_lead on a memo; emails are sent by the
// GitHub Action in scripts/reminders.js. Uses globals from app.js.

const REMIND_LEADS = [[0, 'at the time'], [15, '15 min before'], [60, '1 hour before'], [1440, '1 day before']];

function fmtRemind(d) {
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString('en', { weekday: 'short', month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function remindRowHtml(remindAt, lead = 60) {
  const v = remindAt ? toLocalInput(new Date(remindAt)) : '';
  return `<span class="remind-label">⏰ Remind me</span>
    <input type="datetime-local" class="remind-at" value="${v}" min="${toLocalInput(new Date())}" aria-label="Reminder time" />
    <select class="remind-lead" aria-label="Email me">
      ${REMIND_LEADS.map(([m, l]) => `<option value="${m}" ${m === lead ? 'selected' : ''}>email ${l}</option>`).join('')}
    </select>
    <button type="button" class="remind-clear icon-btn" aria-label="Remove reminder">×</button>`;
}

// Reads a remind row; returns { remind_at, remind_lead } or { remind_at: null }.
function readRemindRow(row) {
  if (!row || row.classList.contains('hidden')) return { remind_at: null };
  const v = row.querySelector('.remind-at').value;
  if (!v) return { remind_at: null };
  return { remind_at: new Date(v).toISOString(), remind_lead: +row.querySelector('.remind-lead').value };
}

function remindPill(m) {
  if (!m.remind_at) return '';
  const d = new Date(m.remind_at);
  const past = d < new Date();
  const cls = m.reminded_at ? 'sent' : past ? 'past' : '';
  const note = m.reminded_at ? ' · emailed' : '';
  return `<span class="remind-pill ${cls}" title="Email ${REMIND_LEADS.find(([x]) => x === m.remind_lead)?.[1] || ''}">⏰ ${fmtRemind(d)}${note}</span>`;
}

function upcomingHtml(list) {
  if (!list.length) return '';
  return `<section class="day upcoming-day"><div class="day-head"><span>⏰ Upcoming</span><span class="day-count">${list.length}</span></div>
    <div class="day-memos">${list.map(m => memoHtml(m, true)).join('')}</div></section>`;
}

function resetComposeRemind() {
  const row = $('compose-remind');
  row.innerHTML = remindRowHtml(null);
  row.classList.add('hidden');
  $('compose-remind-btn').classList.remove('on');
}

function wireReminders() {
  resetComposeRemind();
  $('compose-remind-btn').addEventListener('click', () => {
    const row = $('compose-remind');
    const opening = row.classList.contains('hidden');
    row.classList.toggle('hidden', !opening);
    $('compose-remind-btn').classList.toggle('on', opening);
    if (opening) {
      const inp = row.querySelector('.remind-at');
      if (!inp.value) {   // default: tomorrow 09:00
        const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0);
        inp.value = toLocalInput(d);
      }
    }
  });
  $('compose-remind').addEventListener('click', e => {
    if (e.target.closest('.remind-clear')) resetComposeRemind();
  });
}

// When an Upcoming reminder's time passes while the page is open, move it out of
// Upcoming (back to its day) without needing a reload.
setInterval(() => {
  if (!state.user || state.view !== 'home' || state.selecting || document.querySelector('.memo.editing')) return;
  const now = new Date();
  if ((state.upcoming || []).some(m => new Date(m.remind_at) <= now)) loadMemos(true);
}, 30_000);
