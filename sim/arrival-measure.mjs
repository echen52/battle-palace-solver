// ── sim/arrival-measure.mjs ────────────────────────────────────────────────
// What the trainer box and the second mon's arrival would tell the page, on
// battles drawn like the streak sim's (sim/draw.mjs, late pool, level 50).
// For each battle and each of your mons as the one out when the lead faints:
// the second is the AI's real pick (next-in.js mostSuitable), the third the
// other one. Four ways to estimate the third: the page now (bracket, no
// evidence), + trainer, + arrival evidence, + both.
//   node sim/arrival-measure.mjs [battles=2000] [seed=1]
import * as N from "../engine/next-in.js";
import { FRONTIER_TRAINERS } from "../engine/frontier-trainers.js";
import { FRONTIER_POOL } from "../engine/frontier-pool.js";
import { SPECIES } from "../engine/species-data.js";
import { makeDraw, isSpenser, FIRST_LATE } from "./draw.mjs";
import { ivTierOdds } from "../site/ui-logic.js";

const BATTLES = Number(process.argv[2] ?? 2000), SEED = Number(process.argv[3] ?? 1);
const YOU = {
  Salamence: { types: ["Dragon", "Flying"], ability: "Intimidate" }, Suicune: { types: ["Water", "Water"], ability: "Pressure" },
  Snorlax: { types: ["Normal", "Normal"], ability: "Immunity" }, Metagross: { types: ["Steel", "Psychic"], ability: "Clear Body" },
  Latios: { types: ["Dragon", "Psychic"], ability: "Levitate" }, Swampert: { types: ["Water", "Ground"], ability: "Torrent" },
};
for (const y of Object.values(YOU)) y.foresighted = false;
const typesOf = (id) => { const t = SPECIES[N.poolEntry(id).species].types; return [t[0], t[1] ?? t[0]]; };
const species = (id) => N.poolEntry(id).species;
const BRACKET = N.trainerPrior({ challenge: 8, battle: 1 }); // challenge 8+: one range for every battle
const drawable = (tid) => [...new Set(FRONTIER_TRAINERS[tid].monSet.filter((m) => m <= 849))];
const bracketSets = new Set(BRACKET.flatMap(({ id }) => drawable(id)));
const setsOfSpecies = (pool, sp) => [...pool].filter((m) => species(m) === sp);

const distCache = new Map();
const distFor = (key, prior, lead) => { const k = `${key}|${lead}`; if (!distCache.has(k)) distCache.set(k, N.teammateDist(prior, lead)); return distCache.get(k); };
// set-level odds of the third (IVs summed)
function thirdOdds(dist, you, fainted, secondIds, evidence) {
  const ev = N.arrivalEvidence(dist, you, fainted, secondIds);
  const m = new Map();
  for (const x of ev.thirds) m.set(x.id, (m.get(x.id) ?? 0) + (evidence ? x.p : x.prior));
  return { odds: m, seconds: ev.seconds };
}
const stat = () => ({ n: 0, pTrue: 0, logp: 0, top1: 0, top1Sp: 0, cands: 0 });
const S = { now: stat(), trainer: stat(), evidence: stat(), both: stat() };
const lead = { n: 0, listBracket: 0, listTrainer: 0, spBracket: 0, spTrainer: 0, ivP: 0 };
const sec = { n: 0, multi: 0, pPrior: 0, pPost: 0, top1Prior: 0, top1Post: 0 };
const sec2 = { n: 0, multi: 0, pPrior: 0, pPost: 0, top1Prior: 0, top1Post: 0 };
let impossible = 0;

const { drawBattle } = makeDraw(SEED);
let done = 0;
for (let n = FIRST_LATE; done < BATTLES; n++) {
  if (isSpenser(n)) continue;
  const d = drawBattle(n); done++;
  const ids = d.keys.map((k) => FRONTIER_POOL[k].index), [L0, A, B] = ids, tid = d.trainer;
  const mine = drawable(tid);
  // the lead's set list and IVs
  lead.n++; lead.listBracket += bracketSets.size; lead.listTrainer += mine.length;
  lead.spBracket += setsOfSpecies(bracketSets, species(L0)).length; lead.spTrainer += setsOfSpecies(mine, species(L0)).length;
  lead.ivP += ivTierOdds(d.keys[0], { challenge: 8, battle: 1 }).find((x) => x.iv === d.iv)?.p ?? 0;
  const fainted = { types: typesOf(L0) };
  const priors = { bracket: ["b", BRACKET], trainer: [`t${tid}`, [{ id: tid, p: 1 }]] };
  for (const you of Object.values(YOU)) {
    const pick = N.mostSuitable(you, fainted, [null, { id: A }, { id: B }], 0);
    const second = pick.slot === 1 ? A : B, third = pick.slot === 1 ? B : A;
    for (const [name, priorKey, evid] of [["now", "bracket", false], ["trainer", "trainer", false], ["evidence", "bracket", true], ["both", "trainer", true]]) {
      const dist = distFor(priors[priorKey][0], priors[priorKey][1], L0);
      let r;
      try { r = thirdOdds(dist, you, fainted, [second], evid); } catch (e) { impossible++; continue; }
      const st = S[name], p = r.odds.get(third) ?? 0, sorted = [...r.odds].filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]);
      const spOdds = new Map(); for (const [id, q] of sorted) spOdds.set(species(id), (spOdds.get(species(id)) ?? 0) + q);
      const topSp = [...spOdds].sort((a, b) => b[1] - a[1])[0][0];
      st.n++; st.pTrue += p; st.logp += Math.log2(Math.max(p, 1e-12)); st.cands += sorted.length;
      if (sorted[0][0] === third) st.top1++;
      if (topSp === species(third)) st.top1Sp++;
    }
    // the second's own set (idea 4): species seen, which set?
    for (const [acc, priorKey] of [[sec, "bracket"], [sec2, "trainer"]]) {
      const pool = priorKey === "trainer" ? mine : bracketSets;
      const cands = setsOfSpecies(pool, species(second));
      const dist = distFor(priors[priorKey][0], priors[priorKey][1], L0);
      let ev; try { ev = N.arrivalEvidence(dist, you, fainted, cands); } catch { continue; }
      const live = ev.seconds.filter((x) => x.prior > 0);
      acc.n++;
      if (live.length < 2) { acc.pPrior++; acc.pPost++; acc.top1Prior++; acc.top1Post++; continue; } // one set: certain
      acc.multi++;
      const t = ev.seconds.find((x) => x.id === second);
      acc.pPrior += t.prior; acc.pPost += t.p;
      if ([...live].sort((a, b) => b.prior - a.prior)[0].id === second) acc.top1Prior++;
      if ([...live].sort((a, b) => b.p - a.p)[0].id === second) acc.top1Post++;
    }
  }
}
const pc = (x, n) => `${((100 * x) / n).toFixed(1)}%`;
console.log(`seed ${SEED}, ${done} late-pool battles x ${Object.keys(YOU).length} of your mons out at the KO\n`);
console.log("LEAD (idea 1: trainer box)");
console.log(`  sets in the page's list: bracket ${(lead.listBracket / lead.n).toFixed(0)}, trainer ${(lead.listTrainer / lead.n).toFixed(1)}`);
console.log(`  sets of the lead's species to choose from: bracket ${(lead.spBracket / lead.n).toFixed(2)}, trainer ${(lead.spTrainer / lead.n).toFixed(2)}`);
console.log(`  IVs: page's odds on the true IV without the trainer ${pc(lead.ivP, lead.n)} (with it: 100%)\n`);
console.log("THIRD MON, facing their second (ideas 2-3)");
console.log("  setup      odds on the true 3rd  most-likely set right  most-likely species right  sets listed  bits");
for (const [k, st] of Object.entries(S)) console.log(`  ${k.padEnd(9)}  ${pc(st.pTrue, st.n).padStart(18)}  ${pc(st.top1, st.n).padStart(21)}  ${pc(st.top1Sp, st.n).padStart(25)}  ${(st.cands / st.n).toFixed(1).padStart(11)}  ${(-st.logp / st.n).toFixed(2).padStart(5)}`);
console.log(`  (impossible-arrival errors: ${impossible} -- should be 0, the second is the AI's real pick)\n`);
console.log("SECOND MON's own set (idea 4), species seen; all cases (one candidate set = certain)");
for (const [k, a] of [["bracket", sec], ["trainer", sec2]]) console.log(`  ${k}: ${a.multi}/${a.n} cases with 2+ sets; odds on the true set ${pc(a.pPrior, a.n)} -> ${pc(a.pPost, a.n)} with evidence; most-likely right ${pc(a.top1Prior, a.n)} -> ${pc(a.top1Post, a.n)}`);
