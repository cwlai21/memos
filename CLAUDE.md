# Memos Lite

Static site in `docs/` (GitHub Pages) + Supabase. See README.md.

- Before committing changes under `docs/`, run `scripts/bump-assets.sh` so cached old JS/CSS isn't mixed with a new page.
- Repo is public: never log memo content in GitHub Actions.
- Categories live in Supabase auth `user_metadata.categories`; helpers are in `docs/common.js` (shared with `scripts/recap-email.js`).
