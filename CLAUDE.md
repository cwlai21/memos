# Memos Lite

Static site in `docs/` (GitHub Pages) + Supabase. See README.md.

- Tests: `npm test --prefix scripts` (unit + static + headless-Chrome smoke test against a fake Supabase in `tests/fake-supabase.js`). Add/adjust tests with every feature.
- The pre-commit hook (`.githooks/pre-commit`, enable with `scripts/install-hooks.sh`) runs the tests and re-stamps asset versions (`scripts/bump-assets.sh`) automatically. CI runs the same tests (`.github/workflows/tests.yml`).
- Repo is public: never log memo content in GitHub Actions.
- Categories live in Supabase auth `user_metadata.categories`; helpers are in `docs/common.js` (shared with `scripts/recap-email.js`).
