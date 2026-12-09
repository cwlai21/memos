# Memos Lite

A personal, Memos-style note timeline. Static site on GitHub Pages, data in Supabase
(same project as the habit tracker). No server to run.

## Features
- Markdown memos with `#tags` (Chinese tags work), clickable tag filter + counts
- `- [ ]` task lists you can tick directly in the timeline
- Search, pin, archive/restore, edit, delete
- Image/file attachments (private Supabase Storage bucket, signed URLs)
- 12-week activity heatmap; click a day to filter
- Draft auto-saved while typing; ⌘/Ctrl+Enter to save; paste images straight in
- Light/dark mode, phone layout, "Add to Home Screen" icon
- Export all memos as JSON

## Privacy
The publishable key in `docs/config.js` is public by design. Every row and file is
protected by row-level security: only the signed-in owner can read or write it.

## Setup (once)
1. Supabase → SQL Editor → run `setup.sql`.
2. Authentication → Users → **Add user** → email + password, tick *Auto Confirm User*.
3. Authentication → Sign In / Providers → Email → turn **off** "Allow new users to sign up"
   (also the global "Allow new users to sign up" toggle), so nobody else can create an account.
4. GitHub repo → Settings → Pages → Deploy from branch `main`, folder `/docs`.

## Local preview
`npx serve docs` (or `python3 -m http.server -d docs 8000`) and open the printed URL.

## Notes
- Supabase free projects pause after ~7 days with no activity; using this or the habit
  tracker keeps it awake. Use *Export JSON* now and then as a backup.
