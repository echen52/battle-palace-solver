// Sums the per-trace Level 2 tallies written by l2-each.sh (DIFF_JSON).
// usage: node l2-sum.mjs work/l2/traces [work/l2/traces-given ...]
import fs from "node:fs";
import path from "node:path";

for (const dir of process.argv.slice(2)) {
  const S = { battles: 0, segments: { exact: 0, resync: 0 }, choices: { exact: 0, resync: 0 }, turns: { exact: 0, resync: 0 },
    div: { exact: [], resync: [] }, throws: [], unchecked: 0, decidedTurns: 0, newcomers: 0, newcomerEot: [] };
  const files = fs.readdirSync(dir).filter((f) => /^battle-\d+\.json$/.test(f));
  for (const f of files) {
    const t = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    S.battles += t.battles; S.unchecked += t.unchecked; S.decidedTurns += t.decidedTurns; S.newcomers += t.newcomers ?? 0;
    for (const k of ["exact", "resync"]) {
      S.segments[k] += t.segments[k]; S.choices[k] += t.choices[k]; S.turns[k] += t.turns[k]; S.div[k].push(...t.div[k]);
    }
    S.throws.push(...t.throws); S.newcomerEot.push(...(t.newcomerEot ?? []));
  }
  const heap = fs.existsSync(path.join(dir, "heap.txt")) ? fs.readFileSync(path.join(dir, "heap.txt"), "utf8").trim().split("\n").filter(Boolean) : [];
  console.log(`=== ${dir}: ${files.length} traces summed, ${heap.length} over the 2 GB heap (${heap.join(", ") || "none"})`);
  console.log(`battles ${S.battles}; segments exact ${S.segments.exact}, resync ${S.segments.resync}`);
  for (const k of ["exact", "resync"]) console.log(`${k.padEnd(6)}: ${S.turns[k]} turns, ${S.choices[k]} choices checked, divergences ${S.div[k].length}`);
  console.log(`team-layer switch turns (unchecked) ${S.unchecked}; battle-deciding turns ${S.decidedTurns}; engine throws ${S.throws.length}`);
  console.log(`mid-turn replacements ${S.newcomers}; newcomer HP changed by that turn's end-of-turn effects: ${S.newcomerEot.length}`);
  if (process.argv.includes("--list")) {
    for (const k of ["exact", "resync"]) for (const d of S.div[k]) console.log(`  DIVERGE ${d.replace(/⟦[^⟧]*⟧/g, "").slice(0, 300)}`);
    for (const d of S.newcomerEot) console.log(`  EOT-ON-ENTRY ${d}`);
    for (const d of S.throws) console.log(`  THROW ${d}`);
  }
}
