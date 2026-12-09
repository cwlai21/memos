// Reminder emails. Runs in GitHub Actions every 15 minutes: emails each memo
// whose reminder is due (remind_at - remind_lead <= now) and marks it sent.
// Signs in as you, so RLS applies. The repo is public: never log memo content.

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { marked } = require('marked');
const nodemailer = require('nodemailer');

globalThis.marked = marked;
globalThis.DOMPurify = { sanitize: html => html };
const { escapeHtml, renderMemoBody, categoryFor, expandCategories, CAT_COLORS, plainText } = require('../docs/common.js');

const env = (k, d) => process.env[k] || d;
const APP_URL = env('APP_URL', 'https://cwlai21.github.io/memos/');
const STALE_MS = 12 * 3600e3;   // don't email reminders that are more than 12h past

function supabaseConfig() {
  const src = fs.readFileSync(path.join(__dirname, '../docs/config.js'), 'utf8');
  const get = name => src.match(new RegExp(`${name}\\s*=\\s*'([^']+)'`))[1];
  return { url: get('SUPABASE_URL'), key: get('SUPABASE_ANON_KEY') };
}

// Due once (reminder time - lead) has passed, unless it's already sent or stale.
function isDue(m, now) {
  if (!m.remind_at || m.reminded_at || m.archived) return false;
  const at = new Date(m.remind_at);
  if (now - at > STALE_MS) return false;
  return at - (m.remind_lead || 0) * 60000 <= now;
}

function whenText(remindAt, now) {
  const mins = Math.round((remindAt - now) / 60000);
  if (mins <= 1 && mins >= -1) return 'now';
  if (mins < 0) return `${-mins < 60 ? `${-mins} min` : `${Math.round(-mins / 60)} h`} ago`;
  if (mins < 60) return `in ${mins} min`;
  if (mins < 3 * 60) return `in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
  if (mins < 48 * 60) return `in ${Math.round(mins / 60)} h`;
  return `in ${Math.round(mins / 1440)} days`;
}

function buildEmail(m, cat, now) {
  const at = new Date(m.remind_at);
  const when = at.toLocaleString('en', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const hex = cat ? (CAT_COLORS[cat.color] || CAT_COLORS.gray)[0] : '#d97706';
  // Subject: first real line of text, ignoring the leading "#category #tag" line.
  const lines = plainText(m.content).split('\n').map(l => l.replace(/^(\s*#[\p{L}\p{N}_\-\/]+)+\s*/u, '').trim()).filter(Boolean);
  const firstLine = (lines[0] || cat?.name || 'Reminder').slice(0, 70);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" />
<style>.md p{margin:0 0 .5em}.md ul{margin:0 0 .5em;padding-left:1.3em}.md a{color:#16a34a}
.tag{background:#f1f0ed;color:#57534e;padding:0 5px;border-radius:5px}</style></head>
<body style="margin:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Segoe UI',sans-serif;color:#27272a;font-size:15px;line-height:1.6">
<div style="max-width:560px;margin:0 auto;padding:20px 14px">
  <div style="background:#fff;border:1px solid #e7e5e4;border-left:4px solid ${hex};border-radius:12px;padding:16px 18px">
    <div style="font-size:13px;color:#d97706;font-weight:700;margin-bottom:6px">⏰ ${escapeHtml(when)} · ${escapeHtml(whenText(at, now))}</div>
    ${cat ? `<div style="font-size:13px;color:${hex};font-weight:600;margin-bottom:4px">${escapeHtml(cat.icon || '')} ${escapeHtml(cat.name)}</div>` : ''}
    <div class="md">${renderMemoBody(m.content, cat)}</div>
  </div>
  <p style="text-align:center;margin-top:18px"><a href="${APP_URL}" style="background:#16a34a;color:#fff;text-decoration:none;padding:9px 18px;border-radius:8px;font-weight:600">Open Memos</a></p>
</div></body></html>`;
  return {
    subject: `⏰ ${firstLine} — ${when}`,
    html,
    text: `Reminder: ${when} (${whenText(at, now)})\n\n${plainText(m.content)}\n\n${APP_URL}`,
  };
}

async function main() {
  const now = new Date();
  const { url, key } = supabaseConfig();
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data: auth, error: authError } = await db.auth.signInWithPassword({ email: env('MEMOS_EMAIL'), password: env('MEMOS_PASSWORD') });
  if (authError) throw new Error(`Supabase sign-in failed: ${authError.message}`);

  // Candidates: unsent reminders up to 1 day + max lead ahead.
  const { data: rows, error } = await db.from('memos').select('*')
    .eq('archived', false).is('reminded_at', null)
    .gte('remind_at', new Date(now - STALE_MS).toISOString())
    .lte('remind_at', new Date(+now + 2 * 86400e3).toISOString());
  if (error) throw error;
  const due = rows.filter(m => isDue(m, now));
  console.log(`${rows.length} pending reminder(s), ${due.length} due.`);
  if (!due.length) return;

  const { data: tagRows } = await db.from('memos').select('tags').eq('archived', false).limit(5000);
  const cats = expandCategories(auth.user.user_metadata?.categories || [], tagRows || []);
  const user = env('GMAIL_USER');
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass: env('GMAIL_APP_PASSWORD') } });

  for (const m of due) {
    const mail = buildEmail(m, categoryFor(m.tags, cats), now);
    await transport.sendMail({ from: `Memos <${user}>`, to: env('RECAP_TO', user), subject: mail.subject, html: mail.html, text: mail.text });
    const { error: e } = await db.from('memos').update({ reminded_at: new Date().toISOString() }).eq('id', m.id);
    if (e) throw e;
    console.log(`Sent reminder for memo ${m.id}.`);
  }
}

module.exports = { buildEmail, whenText, isDue };
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
