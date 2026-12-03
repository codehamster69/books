#!/usr/bin/env bash

TEST_PATH=("$@")

if [ $# -eq 0 ]; then
  TEST_PATH=()
  while IFS= read -r -d '' test_file; do
    TEST_PATH+=("$test_file")
  done < <(find . -type d -name node_modules -prune -o -type f -path '*/tests/*' -name '*.spec.ts' -print0)
fi

export IS_TEST=true
./scripts/runner.sh ./node_modules/.bin/tape "${TEST_PATH[@]}" | ./node_modules/.bin/tap-spec
exit "${PIPESTATUS[0]}"
