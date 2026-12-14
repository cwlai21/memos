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
const { escapeHtml, renderMemoBody, computeRecap, localDateStr, WEEKDAYS, CAT_COLORS, categoryFor, categoryForTag, expandCategories } = require('../docs/common.js');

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
const tint = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const unescapeHtml = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Email clients ignore CSS variables, so color #tags inline.
function colorTags(html, cats, memoCat) {
  return html.replace(/<span class="tag" data-tag="([^"]*)">/g, (m, tag) => {
    const cat = memoCat || categoryForTag(unescapeHtml(tag), cats);
    return cat ? `<span class="tag" style="background:${tint(catHex(cat), 0.14)};color:${catHex(cat)}">` : m;
  });
}

function buildEmail(memos, start, end, urls, cats = []) {
  const r = computeRecap(memos, cats);
  const last = new Date(end - 1);
  const fmt = d => d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
  const label = `${fmt(start)} – ${fmt(last)}, ${last.getFullYear()}`;
  const tasks = openTaskLines(memos);
  const maxWd = Math.max(1, ...r.weekdays);

  const tile = (v, l) => `<td style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:12px 14px;width:25%">
      <div style="font-size:24px;font-weight:700;color:#16a34a">${v}</div><div style="font-size:12px;color:#71717a">${l}</div></td>`;

  const memoHtml = m => {
    const cat = categoryFor(m.tags, cats);
    const edge = cat ? `border-left:4px solid ${catHex(cat)};` : '';
    const badge = cat ? `<span style="color:${catHex(cat)};font-weight:600">${escapeHtml(cat.icon || '')} ${escapeHtml(cat.name)}</span> · ` : '';
    return `
    <div style="background:#fff;border:1px solid #e7e5e4;${edge}border-radius:12px;padding:12px 16px;margin:0 0 10px">
      <div style="font-size:12px;color:#71717a;margin-bottom:4px">${badge}${new Date(m.created_at).toLocaleString('en', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
      <div class="md">${colorTags(renderMemoBody(m.content, cat), cats, cat)}</div>
      ${m.attachments.length ? `<div>${m.attachments.map(a => {
        const u = urls[a.path];
        if (!u) return '';
        return a.type.startsWith('image/')
          ? `<a href="${u}"><img src="${u}" alt="${escapeHtml(a.name)}" width="140" style="width:140px;height:140px;object-fit:cover;border-radius:8px;margin:6px 6px 0 0;border:1px solid #e7e5e4" /></a>`
          : `<div style="margin-top:6px"><a href="${u}" style="color:#16a34a">📄 ${escapeHtml(a.name)}</a></div>`;
      }).join('')}</div>` : ''}
    </div>`;
  };

  const shown = memos.slice(0, 100);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" />
<style>
  .md p{margin:0 0 .5em} .md ul,.md ol{margin:0 0 .5em;padding-left:1.3em}
  .md pre{background:#f1f0ed;padding:8px 10px;border-radius:8px;overflow-x:auto}
  .md code{background:#f1f0ed;padding:1px 4px;border-radius:4px}
  .md blockquote{margin:0 0 .5em;padding-left:10px;border-left:3px solid #e7e5e4;color:#71717a}
  .md img{max-width:100%} .md a{color:#16a34a}
  .tag{background:#dcfce7;color:#166534;padding:0 5px;border-radius:5px}
</style></head>
<body style="margin:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Segoe UI',sans-serif;color:#27272a;font-size:15px;line-height:1.6">
<div style="max-width:640px;margin:0 auto;padding:20px 14px">
  <div style="background:#16a34a;color:#fff;border-radius:12px;padding:20px">
    <div style="opacity:.85;font-size:14px">Your 2-week Memos recap</div>
    <div style="font-size:24px;font-weight:700">${label}</div>
  </div>

  <table role="presentation" cellspacing="8" style="width:100%;margin:6px -8px 0;border-collapse:separate"><tr>
    ${tile(r.memos, 'memos')}${tile(r.activeDays, 'active days')}${tile(r.longestStreak, 'day streak')}${tile(r.photos, 'photos')}
  </tr></table>

  ${r.memos === 0 ? `<p style="text-align:center;color:#71717a;padding:20px 0">No memos in the last two weeks. <a href="${APP_URL}" style="color:#16a34a">Write one?</a></p>` : `
  ${r.categories.length ? `<h3 style="font-size:15px;margin:16px 0 8px">Categories</h3>
    <table role="presentation" style="width:100%;border-collapse:collapse">${r.categories.map(c => `
      <tr><td style="padding:3px 8px 3px 0;white-space:nowrap;width:1%">${escapeHtml(c.icon || '')} ${escapeHtml(c.name)}</td>
        <td style="padding:3px 0"><div style="height:8px;background:#f1f0ed;border-radius:4px"><div style="height:8px;width:${Math.round((c.count / r.categories[0].count) * 100)}%;background:${catHex(c)};border-radius:4px"></div></div></td>
        <td style="padding:3px 0 3px 8px;color:#71717a;font-size:13px;width:1%">${c.count}</td></tr>`).join('')}</table>` : ''}

  ${r.tags.length ? `<h3 style="font-size:15px;margin:16px 0 8px">Top tags</h3>
    <div>${r.tags.slice(0, 10).map(([t, c]) => {
      const cat = categoryForTag(t, cats);
      const colors = cat ? `background:${tint(catHex(cat), 0.14)};color:${catHex(cat)}` : 'background:#dcfce7;color:#166534';
      return `<span style="display:inline-block;${colors};border-radius:999px;padding:2px 10px;margin:0 6px 6px 0;font-size:13px">#${escapeHtml(t)} · ${c}</span>`;
    }).join('')}</div>` : ''}

  <h3 style="font-size:15px;margin:16px 0 8px">Busiest days</h3>
  <table role="presentation" style="width:100%;border-collapse:collapse"><tr style="vertical-align:bottom;height:70px">
    ${r.weekdays.map(n => `<td style="text-align:center;padding:0 4px"><div style="font-size:11px;color:#71717a">${n || ''}</div>
      <div style="height:${Math.max(3, Math.round((n / maxWd) * 56))}px;background:${n ? '#4ade80' : '#e7e5e4'};border-radius:4px"></div></td>`).join('')}
  </tr><tr>${WEEKDAYS.map(d => `<td style="text-align:center;font-size:12px;color:#71717a">${d}</td>`).join('')}</tr></table>

  ${tasks.length ? `<h3 style="font-size:15px;margin:16px 0 8px">Still open (${tasks.length})</h3>
    <div style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:10px 16px">
      ${tasks.slice(0, 30).map(t => `<div>☐ ${escapeHtml(t.text)} <span style="color:#a1a1aa;font-size:12px">${fmt(new Date(t.date))}</span></div>`).join('')}
    </div>` : ''}

  <h3 style="font-size:15px;margin:16px 0 8px">All memos</h3>
  ${shown.map(memoHtml).join('')}
  ${memos.length > shown.length ? `<p style="color:#71717a">…and ${memos.length - shown.length} more in the app.</p>` : ''}`}

  <p style="text-align:center;margin-top:20px"><a href="${APP_URL}" style="background:#16a34a;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:600">Open Memos</a></p>
  <p style="text-align:center;color:#a1a1aa;font-size:12px">Sent every other Sunday by your memos repo's GitHub Action. Photo links expire in 7 days.</p>
</div></body></html>`;

  const text = `Your 2-week Memos recap (${label})\n${r.memos} memos · ${r.activeDays} active days · ${r.longestStreak}-day streak · ${r.photos} photo${r.photos === 1 ? "" : "s"}\n` +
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
  const mail = buildEmail(memos, start, end, urls, cats);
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
