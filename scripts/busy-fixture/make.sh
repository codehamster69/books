#!/usr/bin/env bash
# Rebuilds importers/busy/tests/fixtures/demo-busy-backup.zip, a made-up Busy
# company backup (db.bds plus one db1YYYY.bds per year, Access Jet 4 files),
# from importers/busy/tests/busyFixture.ts. Needs Java 17+, Node 24 and zip.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/lib" "$work/out"
for jar in \
  com/healthmarketscience/jackcess/jackcess/4.0.8/jackcess-4.0.8.jar \
  org/apache/commons/commons-lang3/3.14.0/commons-lang3-3.14.0.jar \
  commons-logging/commons-logging/1.3.0/commons-logging-1.3.0.jar; do
  curl -sSfL -o "$work/lib/$(basename "$jar")" "https://repo1.maven.org/maven2/$jar"
done

cd "$root"
scripts/runner.sh "$here/dumpFixture.ts" "$work/dump.tsv"
javac -d "$work/classes" -cp "$work/lib/*" "$here/MakeBusyFixture.java"
java -Duser.timezone=UTC -cp "$work/classes:$work/lib/*" MakeBusyFixture "$work/dump.tsv" "$work/out"

mkdir -p "$root/importers/busy/tests/fixtures"
rm -f "$root/importers/busy/tests/fixtures/demo-busy-backup.zip"
(cd "$work/out" && touch -t 202301010000 *.bds && TZ=UTC zip -q -X -D "$root/importers/busy/tests/fixtures/demo-busy-backup.zip" *.bds)
echo "Wrote importers/busy/tests/fixtures/demo-busy-backup.zip"
