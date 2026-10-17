// diff-palace.mjs -- Level 1 of the Palace emulator check: the Palace layer
// against real ROM battles (palace_harness.py traces), from ROM observables
// alone (no engine battle state needed). Per battler choice:
//
//   latch    the low-HP flag at the choice (palaceFlags bit b) follows the rule
//            of palace.js lowHpCheck: set when HP <= floor(maxHP/2), HP > 0 and
//            not asleep at a checkpoint (switch-in, or the start of every turn
//            after the first); sticky while the same mon stays in.
//   roll     YOUR nature roll, exactly: percent = Random() % 100 from the saved
//            RNG (harness), decoded through palace.js NATURE_GROUP_THRESHOLDS
//            and the latch into a group; the AI mask the ROM wrote must be that
//            group's slots with PP (or, for an empty group, no new mask: the
//            fallback ran and the AI did not).
//   group    the OPPONENT's mask must be exactly one group's slots with PP, a
//            group its nature row gives nonzero odds; no mask = the fallback,
//            which needs a rolled group with no PP move.
//   loaf     after a fallback the ROM's palaceUnableToUseMove flag is the 50%
//            coin (battle_gfx_sfx_util.c:255-260): counted, then tested.
//   odds     the opponent's observed outcomes {Attack, Defense, Support,
//            fallback} vs the engine's predicted odds, summed over all choices
//            (chi-square, 3 df).
//
// usage: node diff-palace.mjs TRACE_DIR_OR_FILES...   (exit 1 on any divergence)
import fs from "node:fs";
import path from "node:path";

process.env.PU_SIM ??= new URL("../engine/", import.meta.url).pathname.replace(/^\//, ""); // this repo's engine, the way emu-ids.mjs wants it ("C:/.../engine/")
const { moveName, natureName, speciesName } = await import(new URL("../../arena-solver/tools/emu-ids.mjs", import.meta.url).href);
const P = await import("../engine/palace.js");
const { palaceMoveGroup, NATURE_GROUP_THRESHOLDS, decodeNatureRow, ATTACK, DEFENSE, SUPPORT, GROUP_NAMES } = P;

const files = process.argv.slice(2).flatMap((a) =>
  fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter((f) => /^battle-\d+\.json$/.test(f)).map((f) => path.join(a, f)) : [a]);

// the rolled group from a percent, exactly as ChooseMoveAndTargetInBattlePalace
// (src/battle_gfx_sfx_util.c:131-147)
function groupOf(nature, latched, percent) {
  const t = NATURE_GROUP_THRESHOLDS[nature];
  const i0 = latched ? 2 : 0;
  for (let i = i0; i < i0 + 2; i++) if (t[i] > percent) return i - i0;
  return SUPPORT;
}
const groupMask = (moves, pp, g) => moves.reduce((m, id, i) => (id && pp[i] > 0 && palaceMoveGroup(moveName(id)) === g ? m | (1 << i) : m), 0);

const div = [];
const counts = { encored: 0, choices: 0, rollsExact: 0, fallbackYou: 0, fallbackOpp: 0, loafCoin: [0, 0], latchChecks: 0, oppObs: [0, 0, 0, 0], oppExp: [0, 0, 0, 0] };
for (const f of files) {
  const tr = JSON.parse(fs.readFileSync(f, "utf8"));
  if (tr.error) { div.push(`${path.basename(f)}: harness error`); continue; }
  const party = [tr.player, tr.enemy];
  const latchPrev = [{ idx: -1, set: false }, { idx: -1, set: false }];
  for (const [ti, t] of tr.turns.entries()) {
    const where = `${path.basename(f)} T${t.turnCounter}`;
    for (const b of [0, 1]) {
      const c = t.choice[b];
      const idx = t.pre.partyIndex[b];
      const mon = party[b][idx];
      if (!c) continue; // a forced turn: no choice
      // Encore: forced before the controller runs (battle_main.c:4192-4198) --
      // no roll, no AI; the chosen move must be the Encored one
      if (c.encored) {
        counts.encored++;
        if (c.move !== c.encored) div.push(`${where} ${b ? "opp" : "you"} Encored into ${moveName(c.encored)} but chose ${moveName(c.move)}`);
        continue;
      }
      counts.choices++;
      const nature = natureName(mon.nature);
      const maxHP = t.pre.mons[b].maxHP;
      // latch
      const latched = !!((c.latch >> b) & 1);
      const asleep = (c.status1 & 7) !== 0;
      const lowNow = c.hp <= Math.floor(maxHP / 2) && c.hp > 0 && !asleep;
      const sameMon = latchPrev[b].idx === idx;
      const firstTurn = t.turnCounter === 0;
      // a checkpoint ran this turn unless it is the battle's first turn and the mon has not switched
      const expected = (sameMon && latchPrev[b].set) || (lowNow && !(firstTurn && sameMon));
      // a mon that came in this turn was checked at switch-in, at its entry HP
      const okLatch = latched === expected || (!sameMon && latched === lowNow);
      counts.latchChecks++;
      if (!okLatch) div.push(`${where} ${b ? "opp" : "you"} latch ${latched} expected ${expected} (hp ${c.hp}/${maxHP}, asleep ${asleep})`);
      latchPrev[b] = { idx, set: latched };
      const row = decodeNatureRow(nature, latched);
      const masks = [ATTACK, DEFENSE, SUPPORT].map((g) => groupMask(c.moves, c.pp, g));
      if (b === 0) {
        // the nibble before your choice: the opponent's mask if it chose first this turn, else 0 (cleared at turn start)
        const before = t.choice[1] && t.choice[1].frame < c.frame ? t.choice[1].mask : 0;
        const g = groupOf(nature, latched, c.percent);
        const want = masks[g];
        if (want) {
          if (c.mask !== want) div.push(`${where} you ${speciesName(mon.species)} ${nature} roll ${c.percent} -> ${GROUP_NAMES[g]}: mask ${c.mask.toString(2)} vs expected ${want.toString(2)}`);
          else counts.rollsExact++;
        } else {
          counts.fallbackYou++;
          if (c.mask !== before) div.push(`${where} you roll ${c.percent} -> empty ${GROUP_NAMES[g]}: the AI should not run, but mask ${c.mask.toString(2)} (before ${before.toString(2)})`);
          else counts.rollsExact++;
          counts.loafCoin[t.unable[0] ? 1 : 0]++;
        }
      } else {
        const exp = [0, 0, 0, 0];
        for (const g of [ATTACK, DEFENSE, SUPPORT]) (masks[g] ? (exp[g] += row[g]) : (exp[3] += row[g]));
        exp.forEach((p, k) => (counts.oppExp[k] += p));
        if (c.mask) {
          const g = masks.indexOf(c.mask);
          if (g < 0) div.push(`${where} opp mask ${c.mask.toString(2)} is no group's PP slots (${masks.map((m) => m.toString(2))})`);
          else if (row[g] === 0) div.push(`${where} opp group ${GROUP_NAMES[g]} has zero odds for ${nature} (latch ${latched})`);
          else counts.oppObs[g]++;
        } else {
          counts.fallbackOpp++;
          if (exp[3] === 0) div.push(`${where} opp: no mask (fallback) but every group with odds has a PP move (${masks.map((m) => m.toString(2))})`);
          else counts.oppObs[3]++;
          counts.loafCoin[t.unable[1] ? 1 : 0]++;
        }
      }
    }
  }
}

// chi-square of the opponent's outcomes vs the predicted odds (categories with expectation > 0)
let chi = 0, df = -1;
for (let k = 0; k < 4; k++) if (counts.oppExp[k] > 0) { chi += (counts.oppObs[k] - counts.oppExp[k]) ** 2 / counts.oppExp[k]; df++; }
const [stay, loaf] = counts.loafCoin, nCoin = stay + loaf;
const zCoin = nCoin ? (loaf - nCoin / 2) / Math.sqrt(nCoin / 4) : 0;

console.log(`battles ${files.length}, choices ${counts.choices} (+ ${counts.encored} Encored turns, forced), latch checks ${counts.latchChecks}`);
console.log(`your rolls decoded exactly: ${counts.rollsExact} (fallbacks ${counts.fallbackYou})`);
console.log(`opponent outcomes  observed A/D/S/fallback: ${counts.oppObs.join(" / ")}`);
console.log(`                   expected A/D/S/fallback: ${counts.oppExp.map((x) => x.toFixed(1)).join(" / ")}`);
console.log(`                   chi-square ${chi.toFixed(2)} on ${df} df`);
console.log(`fallback loaf coin: ${loaf} loaf / ${stay} act of ${nCoin} (z ${zCoin.toFixed(2)} vs 50%)`);
console.log(`divergences: ${div.length}`);
for (const d of div.slice(0, 40)) console.log("  DIVERGE " + d);
process.exit(div.length ? 1 : 0);
