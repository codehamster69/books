#!/usr/bin/env bash

# With arguments: runs just those spec files.
# Without: runs every spec file, split over a few processes to use all cores.

export IS_TEST=true
# Types are checked by `yarn typecheck`, which covers the spec files too.
export TS_NODE_TRANSPILE_ONLY=true
# Ledra's users are in India. Dates that are a day off only show east of UTC.
export TZ="${TZ:-Asia/Kolkata}"

run_tape() {
  ./scripts/runner.sh ./node_modules/.bin/tape "$@" | ./node_modules/.bin/tap-spec
  return "${PIPESTATUS[0]}"
}

if [ $# -gt 0 ]; then
  run_tape "$@"
  exit
fi

# Compares timings, so it runs by itself once the others are done.
TIMING_TEST=./backend/database/tests/testAuditPerformance.spec.ts

ALL_TESTS=()
while IFS= read -r test_file; do
  [ "$test_file" = "$TIMING_TEST" ] || ALL_TESTS+=("$test_file")
done < <(find . -type d -name node_modules -prune -o -type f -path '*/tests/*' -name '*.spec.ts' -print | LC_ALL=C sort)

# Electron downloads itself on first launch; do that once, before the split.
./scripts/runner.sh -e 0 || exit 1

CORES=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
SHARDS=$((CORES < 4 ? CORES : 4))
LOGS=$(mktemp -d)
trap 'rm -rf "$LOGS"' EXIT

PIDS=()
for ((shard = 0; shard < SHARDS; shard++)); do
  SHARD_TESTS=()
  for ((i = shard; i < ${#ALL_TESTS[@]}; i += SHARDS)); do
    SHARD_TESTS+=("${ALL_TESTS[$i]}")
  done
  run_tape "${SHARD_TESTS[@]}" >"$LOGS/$shard" 2>&1 &
  PIDS+=($!)
done

STATUS=0
for ((shard = 0; shard < SHARDS; shard++)); do
  wait "${PIDS[$shard]}" || STATUS=1
  cat "$LOGS/$shard"
done

run_tape "$TIMING_TEST" || STATUS=1

[ "$STATUS" -eq 0 ] || echo 'Some tests failed, see above.' >&2
exit "$STATUS"
