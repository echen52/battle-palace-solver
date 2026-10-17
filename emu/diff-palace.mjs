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

// The fallback's candidate moves (src/battle_gfx_sfx_util.c:168-243), from the
// usable slots: count per group; one group with >= 2 usable moves -> that
// group's moves, otherwise every usable move. `bug` keeps the vanilla Support
// test (reads the Defense count against 2 << 8: never true); `bug false` is
// the BUGFIX version. Written from the decomp, independently of palace.js.
function fallbackCands(groups, usable, bug) {
  const slots = [0, 1, 2, 3].filter((i) => usable[i]);
  const n = [0, 0, 0];
  for (const i of slots) n[groups[i]]++;
  const multi = [n[0] >= 2, n[1] >= 2, bug ? false : n[2] >= 2];
  const k = multi.filter(Boolean).length;
  if (k !== 1) return new Set(slots);
  const g = multi.indexOf(true);
  return new Set(slots.filter((i) => groups[i] === g));
}
const CHOICE_BAND = 186;
const STATUS2_TORMENT = 1 << 31;
// CheckMoveLimitations' usable slots (src/battle_util.c:1095-1122) from what the harness read
function usableSlots(c) {
  const { MOVES } = L;
  return c.moves.map((id, i) => {
    if (!id || c.pp[i] === 0) return false;
    if (c.disabled && c.disabled === id) return false;
    if (c.item === CHOICE_BAND && c.choiced && c.choiced !== 0xffff && c.choiced !== id) return false;
    if (c.taunt > 0 && MOVES[moveName(id)].power === 0) return false;
    return true;
  });
}
const L = await import("../engine/logic.js");

const div = [];
const fb = { checked: 0, loafSlot0: 0, tormentSkipped: 0, onlyBug: 0, onlyIntended: 0, both: 0 };
const choiceSeen = { cbLocked: 0, cbLockedValid: 0, nonCbNonzero: 0 };
const counts = { latchedAboveHalf: 0, flips: [0, 0], encored: 0, choices: 0, rollsExact: 0, fallbackYou: 0, fallbackOpp: 0, loafCoin: [0, 0], latchChecks: 0, oppObs: [0, 0, 0, 0], oppExp: [0, 0, 0, 0] };
// One fallback choice: a loaf returns slot 0 (:255-260); otherwise the picked
// slot must be a candidate of the vanilla (bugged) rule. Battles where the two
// rules differ are counted by which rule the pick fits.
function checkFallback(c, loafed, where, who) {
  if (c.status2 & STATUS2_TORMENT) { fb.tormentSkipped++; return; }
  const slot = c.moves.indexOf(c.move);
  if (loafed) {
    fb.loafSlot0++;
    if (slot !== 0) div.push(`${where} ${who} fallback loaf returned slot ${slot}, not 0`);
    return;
  }
  fb.checked++;
  const groups = c.moves.map((id) => (id ? palaceMoveGroup(moveName(id)) : -1));
  const usable = usableSlots(c);
  const bugged = fallbackCands(groups, usable, true), fixed = fallbackCands(groups, usable, false);
  const inBug = bugged.has(slot), inFix = fixed.has(slot);
  if (inBug && !inFix) fb.onlyBug++;
  else if (inFix && !inBug) fb.onlyIntended++;
  else if (inBug && inFix) fb.both++;
  if (!inBug) div.push(`${where} ${who} fallback picked ${moveName(c.move)} (slot ${slot}); vanilla candidates ${[...bugged]}, bugfix ${[...fixed]}`);
}

for (const f of files) {
  const tr = JSON.parse(fs.readFileSync(f, "utf8"));
  if (tr.error) { div.push(`${path.basename(f)}: harness error`); continue; }
  const party = [tr.player, tr.enemy];
  // every latch flip: a set needs <= half HP, HP > 0, awake (palace.js lowHpCheck);
  // a clear needs a switch-out or faint in that turn (battle_main.c:3240, 3335)
  for (const x of tr.latchFlips ?? []) {
    counts.flips[x.to]++;
    const where = `${path.basename(f)} flip turn ${x.turn} ${x.b ? "opp" : "you"}`;
    if (x.to === 1) {
      if (!(x.hp <= Math.floor(x.maxHP / 2) && x.hp > 0 && (x.status1 & 7) === 0)) div.push(`${where}: set at hp ${x.hp}/${x.maxHP}, status1 ${x.status1}`);
    } else {
      const t = tr.turns[x.turn];
      const left = t && (t.pre.partyIndex[x.b] !== t.post?.partyIndex[x.b] || t.pre.mons[x.b].species !== x.species);
      if (!(x.hp === 0 || left)) div.push(`${where}: cleared at hp ${x.hp}/${x.maxHP} with no switch-out or faint`);
    }
  }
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
      // the Choice-lock offset: set only for a Choice Band holder, and to one of its moves
      if (c.choiced && c.choiced !== 0xffff) {
        if (c.item === CHOICE_BAND) { choiceSeen.cbLocked++; if (c.moves.includes(c.choiced)) choiceSeen.cbLockedValid++; }
        else choiceSeen.nonCbNonzero++;
      }
      const nature = natureName(mon.nature);
      const maxHP = t.pre.mons[b].maxHP;
      // latch at the choice. If the mon is low now, a checkpoint (the start of
      // every turn after the first, battle_main.c:4015) must have set it. If it
      // is set while the mon is not low, the last flip of that bit must have
      // been a set -- every set flip is itself checked below (at <= half HP).
      const latched = !!((c.latch >> b) & 1);
      const asleep = (c.status1 & 7) !== 0;
      const lowNow = c.hp <= Math.floor(maxHP / 2) && c.hp > 0 && !asleep;
      const lastFlip = (tr.latchFlips ?? []).filter((x) => x.b === b && x.frame < c.frame).pop();
      counts.latchChecks++;
      if (latched && !lowNow && c.hp > Math.floor(maxHP / 2)) counts.latchedAboveHalf++;
      if (lowNow && !latched && t.turnCounter > 0) div.push(`${where} ${b ? "opp" : "you"} low (hp ${c.hp}/${maxHP}) but not latched`);
      if (latched && !lowNow && !(lastFlip && lastFlip.to === 1)) div.push(`${where} ${b ? "opp" : "you"} latched at hp ${c.hp}/${maxHP} with no set flip`);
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
          checkFallback(c, t.unable[0], where, "you");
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
          checkFallback(c, t.unable[1], where, "opp");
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

console.log(`battles ${files.length}, choices ${counts.choices} (+ ${counts.encored} Encored turns, forced), latch checks ${counts.latchChecks}, latch flips ${counts.flips[1]} set / ${counts.flips[0]} cleared`);
console.log(`latched while above half HP (healed, latch kept): ${counts.latchedAboveHalf} choices`);
console.log(`your rolls decoded exactly: ${counts.rollsExact} (fallbacks ${counts.fallbackYou})`);
console.log(`opponent outcomes  observed A/D/S/fallback: ${counts.oppObs.join(" / ")}`);
console.log(`                   expected A/D/S/fallback: ${counts.oppExp.map((x) => x.toFixed(1)).join(" / ")}`);
console.log(`                   chi-square ${chi.toFixed(2)} on ${df} df`);
console.log(`fallback loaf coin: ${loaf} loaf / ${stay} act of ${nCoin} (z ${zCoin.toFixed(2)} vs 50%)`);
console.log(`fallback picks: ${fb.checked} checked (+ ${fb.loafSlot0} loafs on slot 0, ${fb.tormentSkipped} skipped: Torment);`
  + ` fit only the vanilla rule ${fb.onlyBug}, only the bugfix rule ${fb.onlyIntended}, both ${fb.both}`);
console.log(`Choice lock read (0xC8): ${choiceSeen.cbLocked} locked Choice Band turns, ${choiceSeen.cbLockedValid} on one of its moves; ${choiceSeen.nonCbNonzero} nonzero without a Choice Band`);
console.log(`divergences: ${div.length}`);
for (const d of div.slice(0, 40)) console.log("  DIVERGE " + d);
process.exit(div.length ? 1 : 0);
