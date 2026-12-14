# Memos Lite

A personal, Memos-style note timeline. Static site on GitHub Pages, data in Supabase
(same project as the habit tracker). No server to run.

## Features
- **Batch actions**: ☑ Select → tap memos, *Select day*, or *Select all matching* a tag/search/category →
  Archive, Pin, ＋/− Tag, Move date, Merge, Copy, Delete
- **Reminders**: ⏰ on a memo sets a future time; emailed at the time / 15 min / 1 h / 1 day before
  (`.github/workflows/reminders.yml`, every 15 min — GitHub may run it 5–30 min late). Upcoming ones sit at the top of Home.
- **Week view**: Home shows the current week grouped by day (‹ › to change week, ＋ on a day to add a memo there);
  filters and search show all matches grouped by date
- Markdown memos with `#tags` (Chinese tags work), clickable tag filter + counts
- `- [ ]` task lists you can tick directly in the timeline
- Search, pin, archive/restore, edit, delete
- Image/file attachments (private Supabase Storage bucket, signed URLs)
- 12-week activity heatmap; click a day to filter
- Draft auto-saved while typing; ⌘/Ctrl+Enter to save; paste images straight in
- Light/dark mode, phone layout, "Add to Home Screen" icon
- Export all memos as JSON
- **Categories**: group tags into categories with an icon + color (sidebar → Categories → Manage).
  Write memos as `#category #tag`: tags written next to a category tag join that category automatically,
  and the first category tag in a memo decides its color.
  Memos get a colored edge, icon badge and tinted tags; filter by category. Stored in your Supabase
  auth user metadata (no table needed); also used in Recap, shared links and the recap email.
- **Recap** view (Week / Month / Year): stats, top tags, busiest weekdays, photos, "on this day"
- Share a recap as a PNG image, or as a public link (`share.html?id=…`) with only the memos you tick;
  links can be revoked from the Recap page. Photos in shared links use signed URLs valid for 1 year.

## Automations (GitHub Actions)
- **Bi-weekly recap email** — Claude (claude-opus-5-5, structured output) summarizes the two weeks into
  Sports / Work / Language learning / Others; uses the Claude **subscription** via Claude Code when the
  `CLAUDE_CODE_OAUTH_TOKEN` secret is set (from `claude setup-token`), else the API with `ANTHROPIC_API_KEY`;
  with neither, a plain per-category list is sent.  (`.github/workflows/recap-email.yml`): runs Sundays 20:00 Taipei, sends every
  other week starting 2026-12-13. Needs repo secrets `MEMOS_EMAIL`, `MEMOS_PASSWORD` (your Memos login),
  `GMAIL_USER`, `GMAIL_APP_PASSWORD` (a Google app password), optional `RECAP_TO`.
  Run it now: Actions → Bi-weekly recap email → Run workflow.
- **Memos release alert** (`.github/workflows/memos-release-alert.yml`): Mondays, opens an issue labelled
  `memos-release` when usememos/memos publishes a new version.

## Privacy
The publishable key in `docs/config.js` is public by design. Every row and file is
protected by row-level security: only the signed-in owner can read or write it.

## Setup (once)
1. Supabase → SQL Editor → run `setup.sql` (safe to re-run after updates).
2. Authentication → Users → **Add user** → email + password, tick *Auto Confirm User*.
3. Authentication → Sign In / Providers → Email → turn **off** "Allow new users to sign up"
   (also the global "Allow new users to sign up" toggle), so nobody else can create an account.
4. GitHub repo → Settings → Pages → Deploy from branch `main`, folder `/docs`.

## Tests
- `npm test --prefix scripts` — unit tests (tags, categories, recap, emails, reminders), static checks
  (asset stamps, RLS in setup.sql, no secret keys, no content in Action logs) and a headless-Chrome smoke test.
- `scripts/install-hooks.sh` once per clone: the pre-commit hook then runs the tests and re-stamps assets.
- GitHub runs the same suite on every push (Actions → Tests).

## Local preview
`npx serve docs` (or `python3 -m http.server -d docs 8000`) and open the printed URL.

## Notes
- Supabase free projects pause after ~7 days with no activity; using this or the habit
  tracker keeps it awake. Use *Export JSON* now and then as a backup.
