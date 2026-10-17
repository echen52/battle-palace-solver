// Engine fixes the Palace fork makes to the Arena engine, each against its
// pokeemerald anchor.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const L = await import(pathToFileURL(path.join(here, "../engine/logic.js")).href);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const near = (a, b) => Math.abs(a - b) < 1e-12;
const IV = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
const mk = (species, nature, moves, ability, evs = {}) =>
  L.buildMon({ species, level: 50, nature, moves, ability, item: null, ivs: IV, evs, friendship: 255 });
const pOf = (res, f) => res.filter((r) => f(r.state)).reduce((a, r) => a + r.p, 0);

// ── Protect decay resets on a non-Protect last resulting move ──────────────
// Cmd_setprotectlike (src/battle_script_commands.c:6494-6501).
{
  const you = mk("Snorlax", "Adamant", ["Protect", "Body Slam"], "Thick Fat", { spe: 252 });
  const opp = mk("Slowbro", "Relaxed", ["Splash"], "Oblivious");
  const ctx = { you, opp, noLabels: true };
  const s0 = L.buildStartState({ you, opp });
  const protectedP = (st) => pOf(L.resolveTurn(ctx, st, "Protect", "Splash"), (x) => x.youProtectUses >= 1 && x.youLastResultingMove === "Protect" && x.youProtected !== undefined);
  // after Protect -> Body Slam, the counter (1) is stale and resets: 100%
  const afterOther = { ...s0, youProtectUses: 1, youLastResultingMove: "Body Slam" };
  const r1 = L.resolveTurn(ctx, afterOther, "Protect", "Splash");
  ok(near(pOf(r1, (x) => x.youProtectUses === 1), 1), "Protect after a non-Protect move: succeeds 100%, counter 0 -> 1");
  // after Protect -> Protect: 50%
  const afterProtect = { ...s0, youProtectUses: 1, youLastResultingMove: "Protect" };
  const r2 = L.resolveTurn(ctx, afterProtect, "Protect", "Splash");
  ok(near(pOf(r2, (x) => x.youProtectUses === 2), 0.5), "Protect after Protect: 50%");
  // Endure shares the chain
  const afterEndure = { ...s0, youProtectUses: 1, youLastResultingMove: "Endure" };
  ok(near(pOf(L.resolveTurn(ctx, afterEndure, "Protect", "Splash"), (x) => x.youProtectUses === 2), 0.5), "Protect after Endure: 50% (shared chain)");
  // a prevented action leaves MOVE_UNAVAILABLE: the chain resets
  const afterPrevented = { ...s0, youProtectUses: 2, youLastResultingMove: null };
  ok(near(pOf(L.resolveTurn(ctx, afterPrevented, "Protect", "Splash"), (x) => x.youProtectUses === 1), 1), "Protect after an UNAVAILABLE turn: 100%");
  // the state records the executed move
  ok(r1.every((r) => r.state.youLastResultingMove === "Protect"), "the last resulting move is recorded");
  void protectedP;
}

// ── Destiny Bond lasts until the bonded mon's own next action ──────────────
// CANCELER_FLAGS (src/battle_util.c:2010-2011).
{
  const ghost = mk("Misdreavus", "Timid", ["Destiny Bond", "Psywave"], "Levitate");             // slow here
  const fast = mk("Jolteon", "Timid", ["Thunderbolt"], "Volt Absorb", { spa: 252, spe: 252 });   // faster
  const ctx = { you: ghost, opp: fast, noLabels: true };
  const s0 = L.buildStartState({ you: ghost, opp: fast });
  // Last turn the slower ghost bonded. This turn the faster foe KOs it before it acts.
  const bonded = { ...s0, youDestinyBondActive: true, yourHpPct: (1 / ghost.stats.hp) * 100 };
  const res = L.resolveTurn(ctx, bonded, "Psywave", "Thunderbolt");
  const pKO = pOf(res, (x) => x.yourHpPct <= 0);
  ok(pKO > 0 && near(pOf(res, (x) => x.yourHpPct <= 0 && x.oppHpPct <= 0), pKO),
    "a bond from last turn takes down a faster foe that KOs before the ghost acts");
  // If the ghost acts first this turn, its canceler clears the bond.
  const slowFoe = mk("Slowbro", "Quiet", ["Psychic"], "Oblivious", { spa: 252 }); // slower, and not a Normal move into a Ghost
  const ctx2 = { you: mk("Misdreavus", "Timid", ["Destiny Bond", "Psywave"], "Levitate", { spe: 252 }), opp: slowFoe, noLabels: true };
  const s2 = { ...L.buildStartState({ you: ctx2.you, opp: slowFoe }), youDestinyBondActive: true, yourHpPct: (1 / ctx2.you.stats.hp) * 100 };
  const res2 = L.resolveTurn(ctx2, s2, "Psywave", "Psychic");
  const pKO2 = pOf(res2, (x) => x.yourHpPct <= 0);
  ok(pKO2 > 0 && pOf(res2, (x) => x.yourHpPct <= 0 && x.oppHpPct <= 0) === 0,
    "acting first clears the bond (CANCELER_FLAGS) before the foe's KO");
  // A Palace loaf never reaches the canceler: the bond survives it.
  const res3 = L.resolveTurn(ctx2, s2, "Psywave", "Psychic", { loaf: { you: "escape", opp: null } });
  const pKO3 = pOf(res3, (x) => x.yourHpPct <= 0);
  ok(pKO3 > 0 && near(pOf(res3, (x) => x.yourHpPct <= 0 && x.oppHpPct <= 0), pKO3), "a loaf keeps the bond up");
}

// ── A Substitute takes an OHKO move ─────────────────────────────────────────
// Cmd_tryKO sets the damage (target HP, HP - 1 if enduring); BattleScript_
// EffectOHKO -> HitFromAtkAnimation's datahpupdate puts it into the sub
// (data/battle_scripts_1.s:762-771, 253-260; src/battle_script_commands.c:
// 1865-1892). Found in the Perish team's streak battle 51: Sheer Cold went
// through Blissey's and Suicune's subs.
{
  const opp = mk("Dewgong", "Docile", ["Sheer Cold"], "Thick Fat");
  const you = mk("Suicune", "Modest", ["Splash"], "Pressure", { hp: 252 });
  const ctx = { you, opp, noLabels: true };
  const s0 = L.buildStartState({ you, opp });
  const subFull = { ...s0, youSubstituteHP: Math.floor(you.stats.hp / 4) };
  const r = L.resolveTurn(ctx, subFull, "Splash", "Sheer Cold");
  const pHit = pOf(r, (x) => x.youSubstituteHP == null);
  ok(pHit > 0.25 && pHit < 0.35, `Sheer Cold into a full sub: breaks it on a hit (${pHit.toFixed(3)}; 30% accuracy)`);
  ok(r.every((x) => x.state.yourHpPct === 100), "...and Suicune keeps every HP point");
  // a sub with more HP than the mon has left: dented by the mon's HP, not broken
  const lowMon = { ...s0, yourHpPct: (40 / you.stats.hp) * 100, youSubstituteHP: 51 };
  const r2 = L.resolveTurn(ctx, lowMon, "Splash", "Sheer Cold");
  ok(near(pOf(r2, (x) => x.youSubstituteHP === 11), pHit) && r2.every((x) => x.state.yourHpPct > 0 && Math.abs(x.state.yourHpPct - (40 / you.stats.hp) * 100) < 1e-9),
    "sub 51 on a 40-HP mon: Sheer Cold takes 40 off the sub, the mon untouched");
  // enduring behind a sub: tryKO's damage is HP - 1 (:7546-7550), so a
  // 40-HP sub on a 40-HP mon keeps 1 HP
  const youE = mk("Suicune", "Modest", ["Endure"], "Pressure", { hp: 252 }), ctxE = { you: youE, opp, noLabels: true };
  const endure = { ...L.buildStartState({ you: youE, opp }), yourHpPct: (40 / youE.stats.hp) * 100, youSubstituteHP: 40 };
  ok(near(pOf(L.resolveTurn(ctxE, endure, "Endure", "Sheer Cold"), (x) => x.youSubstituteHP === 1), pHit), "Endure (+3, first) behind a sub: Sheer Cold takes HP - 1 = 39, the sub keeps 1");
  // no sub: the KO as before
  ok(near(pOf(L.resolveTurn(ctx, s0, "Splash", "Sheer Cold"), (x) => x.yourHpPct <= 0), pHit), "no sub: Sheer Cold still KOs on a hit");
}

// ── Weather counts down before its damage: no chip on the turn it ends ─────
// ENDTURN_SANDSTORM / ENDTURN_HAIL (src/battle_util.c:1374-1385, :1410-1424):
// `--weatherDuration == 0` ends the weather INSTEAD of the damage. Emulator:
// traces-given/00191 (Sandstorm on turn 1 chips turns 1-4, subsides on turn 5).
{
  const you = mk("Snorlax", "Adamant", ["Splash"], "Thick Fat");
  const opp = mk("Slowbro", "Relaxed", ["Splash"], "Oblivious");
  const ctx = { you, opp, noLabels: true };
  const s0 = L.buildStartState({ you, opp });
  const chip = (mon) => (Math.max(1, Math.floor(mon.stats.hp / 16)) / mon.stats.hp) * 100;
  for (const w of ["sandstorm", "hail"]) {
    const last = L.resolveTurn(ctx, { ...s0, weatherType: w, weatherTurns: 1 }, "Splash", "Splash");
    ok(last.every((r) => r.state.yourHpPct === 100 && r.state.oppHpPct === 100 && r.state.weatherType == null),
      `${w} with 1 turn left: ends with no chip`);
    const more = L.resolveTurn(ctx, { ...s0, weatherType: w, weatherTurns: 2 }, "Splash", "Splash");
    ok(more.every((r) => near(r.state.yourHpPct, 100 - chip(you)) && r.state.weatherType === w && r.state.weatherTurns === 1),
      `${w} with 2 turns left: chips, 1 left`);
  }
  const perm = L.resolveTurn(ctx, { ...s0, weatherType: "sandstorm", weatherTurns: null }, "Splash", "Splash");
  ok(perm.every((r) => near(r.state.oppHpPct, 100 - chip(opp)) && r.state.weatherType === "sandstorm" && r.state.weatherTurns == null),
    "permanent sandstorm (Sand Stream): chips, stays");
  // a 5-turn sandstorm set this turn chips 4 times then ends (the decomp's count)
  let st = { ...s0, weatherType: "sandstorm", weatherTurns: 5 }, chips = 0;
  for (let t = 0; t < 6 && st.weatherType; t++) {
    const before = st.yourHpPct;
    st = L.resolveTurn(ctx, st, "Splash", "Splash")[0].state;
    if (st.yourHpPct < before) chips++;
  }
  ok(chips === 4 && st.weatherType == null, `a 5-turn sandstorm chips 4 times (got ${chips}) then ends`);
}

// ── White Herb restores at MOVE END, before the foe's move ─────────────────
// ITEMEFFECT_MOVE_END holds HOLD_EFFECT_RESTORE_STATS (src/battle_util.c:
// 3739-3755), run after every move (battle_script_commands.c:4330-4335).
// Emulator: traces-given/00096 (a White Herb Superpower user took the slower
// foe's Earthquake on a restored Defense).
{
  const opp = L.buildMon({ species: "Heracross", level: 50, nature: "Jolly", moves: ["Superpower"], ability: "Guts", item: "White Herb", ivs: IV, evs: { spe: 252 }, friendship: 255 });
  const plain = L.buildMon({ species: "Heracross", level: 50, nature: "Jolly", moves: ["Superpower"], ability: "Guts", item: null, ivs: IV, evs: { spe: 252 }, friendship: 255 });
  const you = mk("Snorlax", "Adamant", ["Earthquake"], "Thick Fat", { atk: 252 });
  const run = (o) => L.resolveTurn({ you, opp: o, noLabels: true, exactRoll: true }, L.buildStartState({ you, opp: o }), "Earthquake", "Superpower");
  const herb = run(opp);
  ok(herb.every((r) => r.state.oppStages.atk >= 0 && r.state.oppStages.def >= 0), "no branch keeps Superpower's -1/-1");
  ok(pOf(herb, (x) => x.oppBerryConsumed) > 0.5, "the herb is used whenever Superpower landed");
  // the Earthquake that follows hits Defense +0: same damage as into a Heracross whose Superpower missed.
  // Compare the largest damage branch (16 rolls, no crit) against a mon at -1 Def: it must be SMALLER.
  const maxDmg = (res) => Math.max(...res.filter((r) => r.state.oppHpPct > 0).map((r) => 100 - r.state.oppHpPct));
  const noHerb = run(plain);
  ok(maxDmg(herb) < maxDmg(noHerb), `Earthquake after the herb does less than into -1 Def (${maxDmg(herb).toFixed(2)}% vs ${maxDmg(noHerb).toFixed(2)}%)`);
}

// ── ENDTURN_ITEMS2: the cure berries run again after Outrage / Yawn ────────
// The last per-battler end-of-turn step (src/battle_util.c:1504-1508), moveTurn
// TRUE: cure berries and White Herb only. Emulator: traces/00161 (a Persim
// Dragonite chose freely the turn after its 2-turn Outrage).
{
  const drag = L.buildMon({ species: "Dragonite", level: 50, nature: "Adamant", moves: ["Outrage"], ability: "Inner Focus", item: "Persim Berry", ivs: IV, evs: {}, friendship: 255 });
  const wall = mk("Skarmory", "Impish", ["Splash"], "Keen Eye");
  const ctx = { you: wall, opp: drag, noLabels: true };
  const s0 = { ...L.buildStartState({ you: wall, opp: drag }), oppLock: { move: "Outrage", kind: "rampage", n: 1 } };
  const res = L.resolveTurn(ctx, s0, "Splash", "Outrage");
  ok(res.every((r) => r.state.oppLock == null && !r.state.oppConfused && r.state.oppBerryConsumed),
    "Outrage's last turn: the self-confusion is cured by Persim the same turn");
  const sleepy = L.buildMon({ species: "Snorlax", level: 50, nature: "Adamant", moves: ["Splash"], ability: "Thick Fat", item: "Lum Berry", ivs: IV, evs: {}, friendship: 255 });
  const ctx2 = { you: sleepy, opp: wall, noLabels: true };
  const y0 = { ...L.buildStartState({ you: sleepy, opp: wall }), youYawnTurns: 1 };
  const yres = L.resolveTurn(ctx2, y0, "Splash", "Splash");
  ok(yres.every((r) => r.state.youStatus == null && r.state.youBerryConsumed), "Yawn's sleep is cured by Lum the same turn");
}

// ── Recoil comes off the HP actually removed ───────────────────────────────
// gHpDealt caps at the target's HP on a KO (src/battle_script_commands.c:
// 1923-1927); MOVE_EFFECT_RECOIL_33 is gHpDealt / 3, min 1 (:2630-2650).
// Emulator: traces-given/00054, 00064, 00154, 00213.
{
  const you = mk("Snorlax", "Adamant", ["Double-Edge"], "Thick Fat", { atk: 252, spe: 252 });
  const opp = mk("Slowbro", "Relaxed", ["Splash"], "Oblivious");
  const ctx = { you, opp, noLabels: true, exactRoll: true };
  const s0 = { ...L.buildStartState({ you, opp }), oppHpPct: (10 / opp.stats.hp) * 100 };
  const res = L.resolveTurn(ctx, s0, "Double-Edge", "Splash");
  const ko = res.filter((r) => r.state.oppHpPct <= 0);
  const lost = (r) => Math.round(((100 - r.state.yourHpPct) / 100) * you.stats.hp);
  ok(ko.length > 0 && ko.every((r) => lost(r) === 3), `an overkill Double-Edge on 10 HP recoils floor(10/3) = 3 (got ${[...new Set(ko.map(lost))]})`);
}

console.log(`${fail ? "FAIL" : "ok"}  engine fixes: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
