// Static checks: syntax, asset references and version stamps, security guards.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const ls = (dir, ext) => fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith(ext)).map(f => `${dir}/${f}`);

test('every JS file parses', () => {
  for (const f of [...ls('docs', '.js'), ...ls('scripts', '.js'), ...ls('tests', '.js')]) {
    assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), `${f} has a syntax error`);
  }
});

test('pages reference existing local files, all version-stamped with one stamp', () => {
  const stamps = new Set();
  for (const page of ['docs/index.html', 'docs/share.html']) {
    const html = read(page);
    const refs = [...html.matchAll(/(?:src|href)="([^"#:]+?\.(?:js|css))(\?v=([0-9a-z]+))?"/g)];
    assert.ok(refs.length > 0, `${page} has no local assets?`);
    for (const [, file, , v] of refs) {
      assert.ok(fs.existsSync(path.join(root, 'docs', file)), `${page} references missing ${file}`);
      assert.ok(v, `${page}: ${file} has no ?v= stamp (run scripts/bump-assets.sh)`);
      stamps.add(v);
    }
  }
  assert.equal(stamps.size, 1, `mixed asset stamps ${[...stamps]} (run scripts/bump-assets.sh)`);
});

test('every app script is loaded by index.html', () => {
  const html = read('docs/index.html');
  for (const f of ['config.js', 'common.js', 'app.js', 'categories.js', 'reminders.js', 'batch.js', 'lightbox.js', 'recap.js']) {
    assert.match(html, new RegExp(`src="${f.replace('.', '\\.')}`), `${f} not loaded`);
  }
  assert.match(read('docs/share.html'), /src="lightbox\.js/, 'share page needs the photo viewer');
  // app.js boots on DOMContentLoaded, so later scripts' functions exist by then.
  assert.match(read('docs/app.js'), /addEventListener\('DOMContentLoaded'/);
});

test('setup.sql keeps row-level security on every table and the attachments bucket private', () => {
  const sql = read('setup.sql');
  for (const t of ['memos', 'recaps', 'job_state']) {
    assert.match(sql, new RegExp(`alter table ${t} enable row level security`), `RLS missing on ${t}`);
    assert.match(sql, new RegExp(`create policy "own ${t}" on ${t}[\\s\\S]*?user_id = auth\\.uid\\(\\)`), `owner policy missing on ${t}`);
  }
  assert.match(sql, /'memo-attachments', 'memo-attachments', false/, 'bucket must be private');
  assert.doesNotMatch(sql, /disable row level security/);
  assert.match(sql, /security definer[\s\S]*get_shared_recap|get_shared_recap[\s\S]*security definer/);
  // Scheduler functions hold the GitHub token: they must not be callable through the API.
  for (const fn of ['dispatch_github_workflow\\(text, jsonb\\)', 'check_due_reminders\\(\\)']) {
    assert.match(sql, new RegExp(`revoke all on function ${fn} from public, anon, authenticated`), `${fn} must be revoked from API roles`);
  }
  assert.match(sql, /alter table cron_state enable row level security/);
  assert.match(sql, /delete from cron\.job_run_details/, 'scheduler logs must be purged (free-tier DB size)');
  assert.doesNotMatch(sql, /github_pat_[A-Za-z0-9]/, 'never commit the token itself');
});

test('no secret keys committed; config uses the publishable key', () => {
  const cfg = read('docs/config.js');
  assert.match(cfg, /SUPABASE_ANON_KEY\s*=\s*'sb_publishable_/);
  const files = [...ls('docs', '.js'), ...ls('docs', '.html'), ...ls('scripts', '.js'), ...ls('.github/workflows', '.yml'), 'setup.sql'];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /sb_secret_[A-Za-z0-9]/, `${f} contains a Supabase secret key`);
    assert.doesNotMatch(s, /service_role/, `${f} mentions service_role`);
    assert.doesNotMatch(s, /eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, `${f} contains a JWT`);
  }
});

test('Action scripts never log memo content (repo and logs are public)', () => {
  for (const f of ['scripts/recap-email.js', 'scripts/reminders.js', 'scripts/summarize.js']) {
    for (const line of read(f).split('\n').filter(l => /console\.(log|error)/.test(l))) {
      assert.doesNotMatch(line, /\b(m|mail|memo|row|r)\.(content|html|text|subject)\b|plainText\(|renderM/, `${f} may log memo content: ${line.trim()}`);
    }
  }
});

test('workflows use Node 22 and read secrets only from secrets.*', () => {
  for (const f of ls('.github/workflows', '.yml')) {
    const y = read(f);
    if (/setup-node/.test(y)) assert.match(y, /node-version: 22/, `${f} must use Node 22 (supabase-js needs native WebSocket)`);
    assert.doesNotMatch(y, /MEMOS_PASSWORD:\s*['"]?[^$\s]/, `${f} hardcodes a password`);
  }
});
