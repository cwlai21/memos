// Bi-weekly recap email. Runs in GitHub Actions every Sunday; only sends on
// every other Sunday counted from RECAP_ANCHOR. Signs in as you (RLS applies),
// so it can only read your own memos.
//
// The repo is public, so this script never logs memo content — only counts.

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { marked } = require('marked');
const nodemailer = require('nodemailer');

globalThis.marked = marked;
globalThis.DOMPurify = { sanitize: html => html };   // your own content, to your own inbox
const { escapeHtml, computeRecap, localDateStr, CAT_COLORS, categoryFor, expandCategories, plainText } = require('../docs/common.js');
const { summarize, summarizeWithClaudeCode } = require('./summarize.js');

const env = (k, d) => process.env[k] || d;
const APP_URL = env('APP_URL', 'https://cwlai21.github.io/memos/');
const ANCHOR = env('RECAP_ANCHOR', '2026-12-13');    // first send date (a Sunday)
const DAYS = 14;

function supabaseConfig() {
  const src = fs.readFileSync(path.join(__dirname, '../docs/config.js'), 'utf8');
  const get = name => src.match(new RegExp(`${name}\\s*=\\s*'([^']+)'`))[1];
  return { url: get('SUPABASE_URL'), key: get('SUPABASE_ANON_KEY') };
}

function isSendDay(today) {
  const days = Math.round((new Date(localDateStr(today) + 'T00:00:00') - new Date(ANCHOR + 'T00:00:00')) / 86400000);
  return days >= 0 && days % DAYS === 0;
}

const SEND_HOUR = 20;                  // recap goes out at 20:00 local on send days
const CATCH_UP_MS = 3 * 86400e3;       // a late/missed run still sends within 3 days

// The most recent scheduled send time (anchor + 14k days, 20:00) at or before `now`.
function lastSendSlot(now) {
  const anchor = new Date(`${ANCHOR}T${String(SEND_HOUR).padStart(2, '0')}:00:00`);
  if (now < anchor) return null;
  const k = Math.floor((now - anchor) / (DAYS * 86400e3));
  const slot = new Date(anchor);
  slot.setDate(anchor.getDate() + k * DAYS);
  return slot;
}

// Send if a slot has passed recently and it hasn't been sent for that slot yet.
function shouldSend(now, lastSent) {
  const slot = lastSendSlot(now);
  if (!slot || now - slot > CATCH_UP_MS) return false;
  return !(lastSent && lastSent >= slot);
}

function openTaskLines(memos) {
  const out = [];
  for (const m of memos) {
    for (const line of m.content.split('\n')) {
      const t = line.match(/^\s*(?:[-*+]|\d+\.)\s+\[ \]\s*(.+)$/);
      if (t) out.push({ text: t[1], date: m.created_at });
    }
  }
  return out;
}

const catHex = c => (CAT_COLORS[c.color] || CAT_COLORS.gray)[0];
const AREA_STYLE = {
  'Sports':            { icon: '🏃', hex: '#16a34a' },
  'Work':              { icon: '💼', hex: '#ea580c' },
  'Language learning': { icon: '🗣', hex: '#2563eb' },
  'Others':            { icon: '📌', hex: '#57534e' },
};

// summary: { overview, areas:[{area,count,summary,highlights}] } from summarize.js, or null
// (no API key / refusal / error) → a compact by-category list instead of prose.
function buildEmail(memos, start, end, urls, cats = [], summary = null) {
  const r = computeRecap(memos, cats);
  const last = new Date(end - 1);
  const fmt = d => d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
  const label = `${fmt(start)} – ${fmt(last)}, ${last.getFullYear()}`;
  const tasks = openTaskLines(memos);
  const card = (inner, edge = '') => `<div style="background:#fff;border:1px solid #e7e5e4;${edge ? `border-left:4px solid ${edge};` : ''}border-radius:12px;padding:14px 16px;margin:0 0 10px">${inner}</div>`;
  const tile = (v, l) => `<td style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:12px 14px;width:25%">
      <div style="font-size:24px;font-weight:700;color:#16a34a">${v}</div><div style="font-size:12px;color:#71717a">${l}</div></td>`;

  let body;
  if (summary) {
    body = (summary.overview ? card(`<div style="font-size:16px">${escapeHtml(summary.overview)}</div>`) : '') +
      summary.areas.map(a => {
        const st = AREA_STYLE[a.area] || AREA_STYLE.Others;
        return card(`
          <div style="font-weight:700;color:${st.hex};font-size:15px;margin-bottom:4px">${st.icon} ${escapeHtml(a.area)}
            <span style="color:#a1a1aa;font-weight:500;font-size:13px">· ${a.count} memo${a.count === 1 ? '' : 's'}</span></div>
          ${a.summary ? `<div>${escapeHtml(a.summary)}</div>` : ''}
          ${a.highlights.length ? `<ul style="margin:6px 0 0;padding-left:1.2em">${a.highlights.map(h => `<li>${escapeHtml(h)}</li>`).join('')}</ul>` : ''}`, st.hex);
      }).join('');
  } else {
    // No AI summary: one line per memo, grouped by category.
    const groups = new Map();
    for (const m of memos.slice().sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      const cat = categoryFor(m.tags, cats);
      const k = cat ? cat.id : '';
      if (!groups.has(k)) groups.set(k, { cat, items: [] });
      groups.get(k).items.push(m);
    }
    body = [...groups.values()].map(({ cat, items }) => card(`
      <div style="font-weight:700;color:${cat ? catHex(cat) : '#57534e'};margin-bottom:4px">${cat ? `${escapeHtml(cat.icon || '')} ${escapeHtml(cat.name)}` : '📌 Other'}
        <span style="color:#a1a1aa;font-weight:500;font-size:13px">· ${items.length}</span></div>
      <ul style="margin:0;padding-left:1.2em">${items.slice(0, 8).map(m => {
        const line = (plainText(m.content).split('\n').map(l => l.replace(/^(\s*#[\p{L}\p{N}_\-\/]+)+\s*/u, '').trim()).find(Boolean) || '(photo)').slice(0, 90);
        return `<li>${escapeHtml(line)} <span style="color:#a1a1aa;font-size:12px">${fmt(new Date(m.created_at))}</span></li>`;
      }).join('')}${items.length > 8 ? `<li style="color:#a1a1aa">…${items.length - 8} more</li>` : ''}</ul>`, cat ? catHex(cat) : '#d6d3d1')).join('');
  }

  const photos = memos.flatMap(m => m.attachments.filter(a => a.type.startsWith('image/') && urls[a.path])).slice(0, 6);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /></head>
<body style="margin:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Segoe UI',sans-serif;color:#27272a;font-size:15px;line-height:1.6">
<div style="max-width:640px;margin:0 auto;padding:20px 14px">
  <div style="background:#16a34a;color:#fff;border-radius:12px;padding:20px">
    <div style="opacity:.85;font-size:14px">Your 2-week Memos recap</div>
    <div style="font-size:24px;font-weight:700">${label}</div>
  </div>

  <table role="presentation" cellspacing="8" style="width:100%;margin:6px -8px 6px;border-collapse:separate"><tr>
    ${tile(r.memos, 'memos')}${tile(r.activeDays, 'active days')}${tile(r.longestStreak, 'day streak')}${tile(r.photos, 'photos')}
  </tr></table>

  ${r.memos === 0 ? `<p style="text-align:center;color:#71717a;padding:20px 0">No memos in the last two weeks. <a href="${APP_URL}" style="color:#16a34a">Write one?</a></p>` : `
  ${body}

  ${tasks.length ? `<h3 style="font-size:15px;margin:16px 0 8px">Still open (${tasks.length})</h3>
    ${card(tasks.slice(0, 30).map(t => `<div>☐ ${escapeHtml(t.text)} <span style="color:#a1a1aa;font-size:12px">${fmt(new Date(t.date))}</span></div>`).join(''))}` : ''}

  ${photos.length ? `<h3 style="font-size:15px;margin:16px 0 8px">Photos</h3>
    <div>${photos.map(a => `<a href="${urls[a.path]}"><img src="${urls[a.path]}" alt="${escapeHtml(a.name)}" width="96" style="width:96px;height:96px;object-fit:cover;border-radius:8px;margin:0 6px 6px 0;border:1px solid #e7e5e4" /></a>`).join('')}</div>` : ''}`}

  <p style="text-align:center;margin-top:20px"><a href="${APP_URL}" style="background:#16a34a;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:600">Open Memos</a></p>
  <p style="text-align:center;color:#a1a1aa;font-size:12px">${summary ? 'Summary written by Claude from your memos. ' : ''}Sent every other Sunday by your memos repo's GitHub Action.</p>
</div></body></html>`;

  const text = `Your 2-week Memos recap (${label})\n${r.memos} memos · ${r.activeDays} active days · ${r.longestStreak}-day streak · ${r.photos} photo${r.photos === 1 ? "" : "s"}\n` +
    (summary ? `\n${summary.overview}\n` + summary.areas.map(a => `\n${a.area.toUpperCase()} (${a.count})\n${a.summary}${a.highlights.map(h => `\n- ${h}`).join('')}`).join('\n') + '\n' : '') +
    (tasks.length ? `\nStill open:\n${tasks.slice(0, 30).map(t => `- ${t.text}`).join('\n')}\n` : '') + `\n${APP_URL}`;

  return { subject: `🗒 Memos recap · ${label}`, html, text, count: r.memos };
}

async function main() {
  const now = new Date();
  const force = env('RECAP_FORCE') === 'true';

  const { url, key } = supabaseConfig();
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data: auth, error: authError } = await db.auth.signInWithPassword({ email: env('MEMOS_EMAIL'), password: env('MEMOS_PASSWORD') });
  if (authError) throw new Error(`Supabase sign-in failed: ${authError.message}`);

  // When was the last recap sent? (job_state row, so late or repeated runs never double-send)
  const { data: st } = await db.from('job_state').select('value').eq('key', 'recap_sent').maybeSingle();
  const lastSent = st?.value ? new Date(st.value) : null;
  if (!force && !shouldSend(now, lastSent)) {
    const slot = lastSendSlot(now);
    console.log(`Nothing due (last slot ${slot ? slot.toISOString() : 'none'}, last sent ${lastSent ? lastSent.toISOString() : 'never'}).`);
    return;
  }

  // The 14 days ending on the slot's Sunday (or today when forced), even if this run is late.
  const ref = force ? now : lastSendSlot(now);
  const start = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - (DAYS - 1));
  const end = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 1);
  const { data: memos, error } = await db.from('memos').select('*')
    .eq('archived', false)
    .gte('created_at', start.toISOString()).lt('created_at', end.toISOString())
    .order('created_at', { ascending: false });
  if (error) throw error;

  const urls = {};
  const paths = memos.flatMap(m => m.attachments.map(a => a.path));
  if (paths.length) {
    const { data, error: e } = await db.storage.from('memo-attachments').createSignedUrls(paths, 7 * 24 * 3600);
    if (e) throw e;
    for (const d of data) if (d.signedUrl) urls[d.path] = d.signedUrl;
  }

  // Learn "#category #tag" pairs from every memo, as the app does.
  const tagRows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error: e } = await db.from('memos').select('tags').eq('archived', false).range(from, from + 999);
    if (e) throw e;
    tagRows.push(...data);
    if (data.length < 1000) break;
  }
  const cats = expandCategories(auth.user.user_metadata?.categories || [], tagRows);
  // AI summary: Claude Code on the Claude subscription if CLAUDE_CODE_OAUTH_TOKEN is set,
  // else the API if ANTHROPIC_API_KEY is set; any failure falls back to the plain list.
  let summary = null;
  const fmtD = d => d.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' });
  const period = `${fmtD(start)} – ${fmtD(new Date(end - 1))}`;
  try {
    if (env('CLAUDE_CODE_OAUTH_TOKEN')) {
      summary = await summarizeWithClaudeCode(memos, cats, period);
    } else if (env('ANTHROPIC_API_KEY')) {
      const Anthropic = require('@anthropic-ai/sdk');
      summary = await summarize(memos, cats, period, new Anthropic());
    } else {
      console.log('No CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY; sending the plain list.');
    }
    if (!summary && memos.length && (env('CLAUDE_CODE_OAUTH_TOKEN') || env('ANTHROPIC_API_KEY'))) console.log('No AI summary; sending the plain list.');
  } catch (e) {
    console.error(`AI summary failed (${e.status || e.message}); sending the plain list.`);
  }
  const mail = buildEmail(memos, start, end, urls, cats, summary);
  if (env('RECAP_DRY_RUN') === 'true') {
    fs.writeFileSync('recap-preview.html', mail.html);
    console.log(`Dry run: wrote recap-preview.html (${mail.count} memos).`);
    return;
  }

  const user = env('GMAIL_USER');
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass: env('GMAIL_APP_PASSWORD') } });
  await transport.sendMail({ from: `Memos <${user}>`, to: env('RECAP_TO', user), subject: mail.subject, html: mail.html, text: mail.text });
  console.log(`Sent recap with ${mail.count} memos.`);
  const { error: se } = await db.from('job_state').upsert({ key: 'recap_sent', value: now.toISOString() }, { onConflict: 'user_id,key' });
  if (se) console.error(`Could not record send time: ${se.message}`);
}

module.exports = { buildEmail, isSendDay, lastSendSlot, shouldSend };
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
