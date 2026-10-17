#!/bin/bash
# Level 2 one trace per node process, heap capped at 2 GB (user, 2026-10-17:
# no task over 2 GB). Writes work/l2/<dir>/<battle>.json tallies; a trace whose
# replay outgrows the heap is listed in work/l2/<dir>/heap.txt, not retried.
# Resumable: tallies already written are skipped.
cd "$(dirname "$0")"
for d in "$@"; do
  out=work/l2/$d; mkdir -p "$out"
  for f in $d/battle-*[0-9].json; do
    b=$(basename "$f" .json)
    [ -f "$out/$b.json" ] && continue
    grep -qx "$b" "$out/heap.txt" 2>/dev/null && continue
    DIFF_JSON="$out/$b.json" node --max-old-space-size=2048 diff-palace-l2.mjs "$f" > /dev/null 2>"$out/$b.err" \
      || { [ -f "$out/$b.json" ] || echo "$b" >> "$out/heap.txt"; }
    [ -s "$out/$b.err" ] || rm -f "$out/$b.err"
  done
  echo "done $d $(ls $out/*.json 2>/dev/null | wc -l) tallies, $(wc -l < $out/heap.txt 2>/dev/null || echo 0) over the heap"
done
