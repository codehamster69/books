#!/usr/bin/env bash

# Type check, ESLint and Prettier side by side, for CI. ESLint is split up
# because type-aware linting of .vue files is slow. Its Prettier rule is off
# since `prettier --check` covers the same files.

export PATH="$PWD/node_modules/.bin:$PATH"
LOGS=$(mktemp -d)
trap 'rm -rf "$LOGS"' EXIT

NAMES=()
PIDS=()
check() {
  "${@:2}" >"$LOGS/${#PIDS[@]}" 2>&1 &
  PIDS+=($!)
  NAMES+=("$1")
}

lint() {
  eslint --rule 'prettier/prettier: off' "$@"
}

# Every second .vue file. src/components isn't linted yet, see .eslintrc.js.
lint_vue() {
  local files=()
  while IFS= read -r file; do
    files+=("$file")
  done < <(git ls-files '*.vue' ':!src/components' ':!website' | awk -v half="$1" 'NR % 2 == half')
  lint "${files[@]}"
}

types_and_format() {
  local status=0
  tsc --noEmit -p . || status=1
  prettier --check . || status=1
  return "$status"
}

check 'Types and formatting' types_and_format
check 'ESLint: ts' lint . --ext ts
check 'ESLint: vue, half 1' lint_vue 1
check 'ESLint: vue, half 2' lint_vue 0

STATUS=0
for i in "${!PIDS[@]}"; do
  wait "${PIDS[$i]}"
  code=$?
  echo "== ${NAMES[$i]}: exit $code"
  cat "$LOGS/$i"
  [ "$code" -eq 0 ] || STATUS=1
done
exit "$STATUS"
