#!/bin/sh
# Use the repo's .githooks (pre-commit runs the test suite and re-stamps assets).
cd "$(dirname "$0")/.." && git config core.hooksPath .githooks && echo "git hooks installed (.githooks)"
