// check-eot-entry.mjs -- the replacement-timing fix against the ROM. On every
// turn where YOUR mon fainted during the actions and was replaced
// (palace_harness.py records the state at the party menu: turn.midFaint), the
// engine predicts the end of turn with the newcomer in (logic.js finishTurn,
// the fix) and, for comparison, the old order (the newcomer untouched by this
// turn's end). Both are compared with the ROM's HP after the turn.
//
// The newcomer's entry HP: its last HP seen in (full on a first entry), less
// Spikes on your side (Cmd_switchineffects, maxHP / ((5 - layers) * 2)).
//
// usage: node check-eot-entry.mjs TRACE_DIR...
import fs from "node:fs";
import path from "node:path";

process.env.PU_SIM ??= new URL("../engine/", import.meta.url).pathname.replace(/^\//, ""); // this repo's engine, the way emu-ids.mjs wants it ("C:/.../engine/")
const { moveName, natureName, speciesName, itemName } = await import(new URL("../../arena-solver/tools/emu-ids.mjs", import.meta.url).href);
const L = await import("../engine/logic.js");
const { SPECIES } = await import("../engine/species-data.js");
console.warn = () => {};

const config = (p) => ({ species: speciesName(p.species), level: p.level, nature: natureName(p.nature), ability: SPECIES[speciesName(p.species)].abilities[p.abilityNum],
  item: itemName(p.item), evs: { ...p.evs }, ivs: { ...p.ivs }, moves: p.moves.map((m) => moveName(m)), friendship: p.friendship });
const statusOf = (s1) => (s1 & 7 ? "sleep" : s1 & 0x88 ? "poison" : s1 & 0x10 ? "burn" : s1 & 0x20 ? "freeze" : s1 & 0x40 ? "paralysis" : null);
const STAGE_KEYS = [null, "atk", "def", "spe", "spa", "spd", "accuracy", "evasion"];
const stagesOf = (m) => Object.fromEntries(STAGE_KEYS.map((k, i) => [k, m.stages[i]]).filter(([k]) => k));

const files = process.argv.slice(2).flatMap((d) => fs.readdirSync(d).filter((f) => /^battle-\d+\.json$/.test(f)).map((f) => path.join(d, f)));
const tally = { cases: 0, newOk: 0, oldOk: 0, differ: 0, differNewOk: 0, differOldOk: 0, survOk: 0, skipped: 0, misses: [], survMisses: [] };
for (const f of files) {
  const tr = JSON.parse(fs.readFileSync(f, "utf8"));
  if (tr.error) continue;
  const seen = new Map(); // your party slot -> last HP seen in
  for (const t of tr.turns) {
    seen.set(t.pre.partyIndex[0], t.pre.mons[0].hp);
    if (!t.midFaint || !t.post) continue;
    const mid = t.midFaint[0];
    const inIdx = t.post.partyIndex[0], oppIdx = mid.partyIndex[1];
    // only the plain case: one replacement, the same foe still in, nothing else switched
    if (inIdx === t.pre.partyIndex[0] || t.post.partyIndex[1] !== oppIdx || t.midFaint.length > 1 || t.post.mons[0].hp === 0 || t.post.mons[1].hp === 0) { tally.skipped++; continue; }
    tally.cases++;
    const you = L.buildMon(config(tr.player[inIdx])), opp = L.buildMon(config(tr.enemy[oppIdx]));
    let entry = seen.get(inIdx) ?? you.stats.hp;
    const spikes = mid.sideStatuses[0] & 0x10 ? mid.sideTimers[0].spikes : 0;
    if (spikes && !you.types.includes("Flying") && you.ability !== "Levitate") entry = Math.max(0, entry - Math.max(1, Math.floor(you.stats.hp / ((5 - spikes) * 2))));
    const om = mid.mons[1], pm = t.post.mons[0];
    const w = mid.weather;
    const ov = {
      yourHpPct: (entry / you.stats.hp) * 100, oppHpPct: (om.hp / opp.stats.hp) * 100,
      youStatus: statusOf(pm.status1), oppStatus: statusOf(om.status1),
      ...(om.status1 & 0x80 ? { oppToxicCounter: (om.status1 >> 8) & 0xf } : {}),
      ...(statusOf(om.status1) === "sleep" ? { oppSleepTurns: om.status1 & 7 } : {}),
      oppStages: stagesOf(om), oppSeeded: !!(om.status3 & 4), oppCursed: !!(om.status2 & (1 << 28)),
      ...(w ? { weatherType: w & 7 ? "rain" : w & 0x18 ? "sandstorm" : w & 0x60 ? "sun" : "hail", weatherTurns: w & 0x54 ? null : mid.weatherDuration } : {}),
    };
    const base = L.buildStartState({ you, opp, yourHpPct: ov.yourHpPct, oppHpPct: ov.oppHpPct, overrides: ov });
    const st = { ...base, youMonFirstTurn: 2, eotPending: true };
    const hp = (s, side) => Math.round(((side ? s.oppHpPct : s.yourHpPct) / 100) * (side ? opp : you).stats.hp);
    // new order: the end of turn with the newcomer in
    const outs = L.finishTurn({ you, opp }, st);
    const newPred = outs.map((r) => [hp(r.state, 0), hp(r.state, 1)]);
    // old order: the newcomer untouched; the survivor's own end of turn ran with no foe in (its HP from the same tail)
    const oldPred = [[entry, null]];
    const rom = [t.post.mons[0].hp, t.post.mons[1].hp];
    // the claim under test is the NEWCOMER's HP; the survivor's is reported apart
    // (its state is rebuilt here from the party-menu snapshot, e.g. a Toxic counter)
    const newOk = newPred.some(([a]) => a === rom[0]);
    const oldOk = oldPred.some(([a]) => a === rom[0]);
    if (newOk) tally.newOk++;
    if (oldOk) tally.oldOk++;
    if (newPred.some(([, b]) => b === rom[1])) tally.survOk++; else tally.survMisses.push(`${path.basename(f)} T${t.turnCounter}`);
    if (rom[0] !== entry || newPred.some(([a]) => a !== entry)) { tally.differ++; if (newOk) tally.differNewOk++; if (oldOk) tally.differOldOk++; }
    if (!newOk) tally.misses.push(`${path.basename(f)} T${t.turnCounter}: ${you.species} entered at ${entry}, ROM after ${rom.join("/")}, engine ${JSON.stringify(newPred)}`);
  }
}
console.log(`mid-turn replacements of yours checked: ${tally.cases} (skipped ${tally.skipped}: double faints / switches / KO'd again)`);
console.log(`  newcomer's HP after the turn -- engine with the fix: ${tally.newOk}/${tally.cases}; old order: ${tally.oldOk}/${tally.cases}`);
console.log(`  of which the turn's end changed it (game or engine): ${tally.differ} -- fix ${tally.differNewOk}, old order ${tally.differOldOk}`);
console.log(`  survivor's HP (state rebuilt from the snapshot): ${tally.survOk}/${tally.cases}`);
for (const m of tally.misses.slice(0, 15)) console.log("  MISS " + m);
process.exit(tally.misses.length ? 1 : 0);
