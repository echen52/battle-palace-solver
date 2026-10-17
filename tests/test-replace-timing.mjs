// A mon that faints DURING the actions is replaced before the end of the turn
// (Cmd_end -> B_ACTION_TRY_FINISH -> HandleFaintedMonActions, src/battle_util.c:
// 638-645); the end of turn then runs with the newcomer in. A mon that faints
// DURING the end of turn is replaced after it (BattleTurnPassed, src/battle_main.c:
// 3963-3968). Found by the emulator check (palace-solver/emu, level 2): 74 of
// 1,528 mid-turn replacements changed HP that turn.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = (f) => pathToFileURL(path.join(here, "../engine", f)).href;
const L = await import(E("logic.js"));
const T = await import(E("team.js"));
const Bt = await import(E("battle.js"));
const N = await import(E("next-in.js"));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const IV = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
const P = (species, nature, moves, ability, extra = {}) =>
  T.buildPlayerMon({ species, level: 50, nature, moves, ability, item: null, ivs: IV, evs: {}, ...extra });
const O = (species, nature, moves, ability, extra = {}) =>
  L.buildMon({ species, level: 50, nature, moves, ability, item: null, ivs: IV, evs: {}, friendship: 255, ...extra });
const hpOf = (st, mon, side = "you") => Math.round(((side === "you" ? st.yourHpPct : st.oppHpPct) / 100) * mon.stats.hp);
const chip = (mon) => Math.max(1, Math.floor(mon.stats.hp / 16));

const snorlax = P("Snorlax", "Adamant", ["Body Slam"], "Thick Fat");
const starmie = P("Starmie", "Timid", ["Surf"], "Natural Cure");
const gyara = P("Gyarados", "Adamant", ["Waterfall"], "Intimidate");
const hitter = O("Salamence", "Adamant", ["Double-Edge"], "Intimidate", { evs: { atk: 252, spe: 252 } });

// 1. Sandstorm: your mon KO'd by the faster foe -> the turn stops before its end;
// the newcomer comes in and THEN takes the chip (and so does the foe).
{
  const tctx = { team: [snorlax, starmie], opp: hitter };
  // 10%: Double-Edge KOs, the chip alone (1/16) would not
  const s0 = { ...T.teamStart(tctx, 0), yourHpPct: 10, weatherType: "sandstorm", weatherTurns: null };
  const res = T.teamTurn(tctx, s0, "stay");
  const ko = res.filter((r) => r.outcome === "replace");
  ok(ko.length > 0 && ko.every((r) => r.state.eotPending), "a faint during the actions leaves the end of turn pending");
  const foeBefore = hpOf(ko[0].state, hitter, "opp"); // after its own recoil, before the chip
  const after = T.replaceDist(tctx, ko[0].state, 1);
  ok(after.length === 1 && !after[0].state.eotPending, "the replacement runs the pending end of turn");
  ok(hpOf(after[0].state, starmie) === starmie.stats.hp - chip(starmie), `the newcomer takes the turn's sand chip (${hpOf(after[0].state, starmie)} of ${starmie.stats.hp})`);
  ok(hpOf(after[0].state, hitter, "opp") === foeBefore - chip(hitter), `the foe takes its chip after the replacement (${foeBefore} -> ${hpOf(after[0].state, hitter, "opp")})`);
}

// 2. A faint DURING the end of turn (the sand chip itself): no pending end; replaced after it, no second chip.
{
  const slow = O("Slowbro", "Relaxed", ["Splash"], "Oblivious");
  const tctx = { team: [snorlax, starmie], opp: slow };
  const s0 = { ...T.teamStart(tctx, 0), yourHpPct: (1 / snorlax.stats.hp) * 100, weatherType: "sandstorm", weatherTurns: null };
  const res = T.teamTurn(tctx, s0, "stay");
  const ko = res.filter((r) => r.outcome === "replace");
  ok(ko.length > 0 && ko.every((r) => !r.state.eotPending), "fainting to the end of turn's own chip leaves nothing pending");
  const after = T.replaceDist(tctx, ko[0].state, 1);
  ok(hpOf(after[0].state, starmie) === starmie.stats.hp, "that replacement comes in after the end of turn: no chip");
}

// 3. Leech Seed planted by your fainted mon drains into the newcomer (a seeder slot is never empty at the end of turn).
{
  const tctx = { team: [snorlax, starmie], opp: hitter };
  const s0 = { ...T.teamStart(tctx, 0), yourHpPct: 1, oppSeeded: true };
  s0.youBench = s0.youBench.slice(); s0.youBench[1] = { ...s0.youBench[1], hpPct: 50 };
  const ko = T.teamTurn(tctx, s0, "stay").find((r) => r.outcome === "replace");
  const after = T.replaceDist(tctx, ko.state, 1)[0].state;
  ok(after.yourHpPct > 50, `the seed drains into the newcomer (Starmie at ${after.yourHpPct.toFixed(1)}% from 50%)`);
}

// 4. A Wrap the fainted mon held is lifted AT the faint (FaintClearSetData): no wrap damage that turn.
{
  const wrapper = O("Dragonite", "Adamant", ["Splash"], "Inner Focus");
  const fast = P("Jolteon", "Timid", ["Thunderbolt"], "Volt Absorb", { evs: { spa: 252, spe: 252 } });
  const tctx = { team: [fast, starmie], opp: wrapper };
  const s0 = { ...T.teamStart(tctx, 0), oppHpPct: 1, youWrapped: { move: "Wrap", n: 4 } };
  const win = T.teamTurn(tctx, s0, "stay").filter((r) => r.outcome === "win");
  ok(win.length > 0 && win.every((r) => r.state.yourHpPct === 100 && r.state.youWrapped == null), "the wrapper KO'd: the wrap ends with no damage");
}

// 5. The opponent's replacement (battle layer, its team known) also comes in before the end of turn and takes the chip.
{
  const team = [P("Snorlax", "Adamant", ["Body Slam"], "Thick Fat", { evs: { atk: 252 } })];
  // a lead with no Endure / Baton Pass / Dig: its KO comes from your move, during the actions
  const keys = ["Sharpedo 1", "Swellow 1", "Ninjask 1"];
  let B;
  try {
    const { getOpponentConfig } = await import(E("opponent-adapter.js"));
    const oppTeam = keys.map((k) => L.buildFrontierOpponent(getOpponentConfig(k, { level: 50, ivTier: 31, allowUnreachableTier: true })));
    B = { team, oppTeam, oppIds: keys.map(N.setId) };
  } catch (e) { B = null; console.log("skip 5:", e.message.slice(0, 80)); }
  if (B) {
    const s0 = { ...Bt.battleStart(B, 0), oppHpPct: 1, weatherType: "sandstorm", weatherTurns: null };
    const res = Bt.battleTurn({ ...B, labels: true }, s0, "stay");
    // the KO by your Body Slam (during the actions); where you loafed, the lead falls to the chip itself
    // and its replacement rightly comes in after the end of turn (checked in 2 for your side)
    const ko = res.filter((r) => r.state.oppActive !== 0 && r.outcome === null && /You uses Body Slam \(hits\)/.test(r.label ?? ""));
    const late = res.filter((r) => r.state.oppActive !== 0 && r.outcome === null && /You loafs/.test(r.label ?? ""));
    ok(late.length > 0 && late.every((r) => r.state.oppHpPct === 100), "the lead KO'd by the chip itself: its replacement enters after it, unchipped");
    const nx = ko.length ? B.oppTeam[ko[0].state.oppActive] : null;
    const immune = nx && (nx.types.some((t) => ["Rock", "Ground", "Steel"].includes(t)) || nx.ability === "Sand Veil");
    ok(ko.length > 0 && ko.every((r) => !r.state.eotPending), "the opponent's replacement ran the pending end of turn");
    ok(nx && (immune || ko.every((r) => hpOf(r.state, nx, "opp") === nx.stats.hp - chip(nx))), `its newcomer (${nx?.species}) takes the turn's sand chip`);
  }
}

// 6. The Arena engine's order is kept behind the flag.
{
  L.ARENA_COMPAT.replaceBeforeEot = true;
  const tctx = { team: [snorlax, starmie], opp: hitter };
  const s0 = { ...T.teamStart(tctx, 0), yourHpPct: 10, weatherType: "sandstorm", weatherTurns: null };
  const ko = T.teamTurn(tctx, s0, "stay").filter((r) => r.outcome === "replace");
  ok(ko.length > 0 && ko.every((r) => !r.state.eotPending), "with ARENA_COMPAT.replaceBeforeEot: nothing pending (the old order)");
  L.ARENA_COMPAT.replaceBeforeEot = false;
}

console.log(`test-replace-timing: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
