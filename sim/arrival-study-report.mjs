// ── sim/arrival-study-report.mjs ───────────────────────────────────────────
// Reads streak.mjs --arrival-study rows: at each of your decisions facing
// their 2nd (it came in after their lead fainted, their 3rd unseen), three
// solves of the same position --
//   base:  the page as it was (challenge + battle, no evidence)
//   again: the same spec, another seed (how often the pick flips on noise)
//   ev:    + the trainer + the arrival evidence
// and asks how often the evidence changes the pick beyond that noise.
//   node sim/arrival-study-report.mjs results/arrival-study/study.jsonl
import fs from "node:fs";

const file = process.argv[2] ?? "results/arrival-study/study.jsonl";
const seen = new Set(), rows = [];
for (const l of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(l), k = `${r.n}|${r.turn}`;
  if (seen.has(k)) continue; // a restarted battle repeats its rows
  seen.add(k); rows.push(r);
}
const N = rows.length, battles = new Set(rows.map((r) => r.n)).size;
const pct = (x, n = N) => `${((100 * x) / n).toFixed(1)}%`;
const diff = (a, b) => a.action !== b.action;

// McNemar (exact, two-sided) on the discordant pairs of two flip indicators
function binomTwoSided(k, n) {
  if (n === 0) return 1;
  let lo = 0; const p = (i) => { let c = 1; for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1); return c / 2 ** n; };
  const m = Math.min(k, n - k);
  for (let i = 0; i <= m; i++) lo += p(i);
  return Math.min(1, 2 * lo);
}

const noise = rows.filter((r) => diff(r.base, r.again)).length;
const evFlip = rows.filter((r) => diff(r.base, r.ev)).length;
const evFlip2 = rows.filter((r) => diff(r.again, r.ev)).length;
// ev disagrees with BOTH no-evidence solves while they agree with each other
const solid = rows.filter((r) => !diff(r.base, r.again) && diff(r.base, r.ev));
// discordant pairs: base vs ev flips vs base vs again flips, per position
const b = rows.filter((r) => diff(r.base, r.ev) && !diff(r.base, r.again)).length;
const c = rows.filter((r) => !diff(r.base, r.ev) && diff(r.base, r.again)).length;

// score shifts: for each lever, ev minus the mean of the two no-evidence
// solves, vs half the gap between those two (noise on that mean)
const shift = [], noiseGap = [];
for (const r of rows) for (let i = 0; i < r.base.levers.length; i++) {
  const lb = r.base.levers[i], la = r.again.levers.find((x) => x[0] === lb[0]), le = r.ev.levers.find((x) => x[0] === lb[0]);
  if (!la || !le) continue;
  shift.push(le[1] - (lb[1] + la[1]) / 2);
  noiseGap.push(Math.abs(lb[1] - la[1]) / 2);
}
const mean = (xs) => xs.reduce((a, x) => a + x, 0) / Math.max(1, xs.length);
const absMean = (xs) => mean(xs.map(Math.abs));

console.log(`${N} decisions facing their 2nd (after the lead fainted, 3rd unseen), from ${battles} battles\n`);
console.log("How often the pick differs");
console.log(`  no evidence vs no evidence (noise alone):  ${noise} / ${N} = ${pct(noise)}`);
console.log(`  no evidence vs trainer + evidence:          ${evFlip} / ${N} = ${pct(evFlip)}   (vs the 2nd seed: ${evFlip2} = ${pct(evFlip2)})`);
console.log(`  discordant: evidence-only flips ${b}, noise-only flips ${c}  ->  McNemar p = ${binomTwoSided(Math.min(b, c), b + c).toFixed(3)}`);
console.log(`  both no-evidence solves agree, the evidence solve picks otherwise: ${solid.length} (${pct(solid.length)}), in ${new Set(solid.map((r) => r.n)).size} battles`);
console.log("\nScore shifts (every lever)");
console.log(`  evidence vs the no-evidence mean: mean ${mean(shift).toFixed(4)}, mean |shift| ${absMean(shift).toFixed(4)}`);
console.log(`  noise on that mean (half the gap between the two no-evidence solves): mean ${mean(noiseGap).toFixed(4)}`);
const big = shift.filter((x) => Math.abs(x) > 0.02).length;
console.log(`  levers moved more than 0.02: ${big} / ${shift.length} = ${pct(big, shift.length)}`);
if (solid.length) {
  console.log("\nThe positions where the evidence changed a pick both no-evidence solves agreed on:");
  const lv = (x) => x.levers.map(([a, v, m]) => `${a} ${v.toFixed(3)}±${m.toFixed(3)}`).join(", ");
  for (const r of solid) {
    console.log(`  battle ${r.n} turn ${r.turn}: ${r.where} (their 2nd came in vs your ${r.arrivalYou})`);
    console.log(`    no evidence: ${r.base.action} [${lv(r.base)}]`);
    console.log(`    again:       ${r.again.action} [${lv(r.again)}]`);
    console.log(`    evidence:    ${r.ev.action} [${lv(r.ev)}]`);
  }
}
