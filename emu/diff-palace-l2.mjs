// diff-palace-l2.mjs -- Level 2 of the Palace emulator check: the ENGINE
// replayed down the line of a real ROM battle (palace_harness.py traces), the
// method of arena-solver/tools/diff-emu.mjs with the Palace layer on top.
//
// A segment is a run of turns with the same two mons in. Per segment the engine
// state starts from the ROM (the battle's first segment is a fresh start, every
// field known: EXACT; a later one is resynced from what the ROM exposes --
// HP, status and its counters, stages, PP, confusion, the latch, Choice lock,
// Encore, Disable, Taunt -- and labelled RESYNC, since e.g. the AI's record of
// seen moves is not read back). Per turn:
//
//   choice  each side's observed choice must have P > 0 among
//           palace.js palaceChoices(): the move, whether the AI ran (your side:
//           the rolled group, exactly; the opponent: a mask was written), and
//           the escape loaf (palaceUnableToUseMove). The Quick Claw draw is the
//           ROM's own gRandomTurnNumber.
//   turn    resolveTurn with those choices must have a branch matching the
//           ROM's state after the turn: HP exactly (16 damage rolls
//           enumerated), status, stat stages, confusion, the latches. Matching
//           branches are carried forward, HP resynced; none = DIVERGENCE.
// A segment ends at a faint or a switch (checked on the side that stays).
//
// usage: node diff-palace-l2.mjs TRACE_DIR_OR_FILES...  [--verbose]
import fs from "node:fs";
import path from "node:path";

process.env.PU_SIM ??= new URL("../engine/", import.meta.url).pathname.replace(/^\//, ""); // this repo's engine, the way emu-ids.mjs wants it ("C:/.../engine/")
const { moveName, natureName, speciesName, abilityName, itemName } = await import(new URL("../../arena-solver/tools/emu-ids.mjs", import.meta.url).href);
const L = await import("../engine/logic.js");
const P = await import("../engine/palace.js");
const { SPECIES } = await import("../engine/species-data.js");
const { itemData } = await import("../engine/item-data.js");
console.warn = () => {};

const args = process.argv.slice(2);
const VERBOSE = args.includes("--verbose");
const files = args.filter((a) => !a.startsWith("--")).flatMap((a) =>
  fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter((f) => /^battle-\d+\.json$/.test(f)).sort().map((f) => path.join(a, f)) : [a]);

function config(p) {
  const sp = SPECIES[speciesName(p.species)];
  const ability = sp?.abilities?.[p.abilityNum];
  if (!ability) throw new Error(`${speciesName(p.species)}: no ability for abilityNum ${p.abilityNum}`);
  return { species: speciesName(p.species), level: p.level, nature: natureName(p.nature), ability, item: itemName(p.item),
    evs: { ...p.evs }, ivs: { ...p.ivs }, moves: p.moves.map((m) => moveName(m)), friendship: p.friendship };
}

// status1 (include/constants/battle.h): sleep 0-2, poison 3, burn 4, freeze 5, paralysis 6, toxic 7, toxic counter 8-11
function statusOf(s1) {
  if (s1 & 7) return "sleep";
  if (s1 & 0x80) return "poison"; // toxic: the engine's poison + a toxic counter
  if (s1 & 0x08) return "poison";
  if (s1 & 0x10) return "burn";
  if (s1 & 0x20) return "freeze";
  if (s1 & 0x40) return "paralysis";
  return null;
}
const STAGE_KEYS = [null, "atk", "def", "spe", "spa", "spd", "accuracy", "evasion"];
const romSide = (m) => {
  const stages = {};
  STAGE_KEYS.forEach((k, i) => { if (k) stages[k] = m.stages[i]; });
  return { hp: m.hp, status: statusOf(m.status1), toxic: !!(m.status1 & 0x80), stages, confused: (m.status2 & 7) !== 0 };
};
const K = (side) => (side === 0 ? "you" : "opp");
const hpOf = (st, side, mon) => Math.round((Math.max(0, side === 0 ? st.yourHpPct : st.oppHpPct) / 100) * mon.stats.hp);
function simSide(st, side, mon) {
  const k = K(side);
  return { hp: hpOf(st, side, mon), status: st[k + "Status"] ?? null, toxic: st[k + "Status"] === "poison" && st[k + "ToxicCounter"] != null,
    stages: { ...st[k + "Stages"] }, confused: !!st[k + "Confused"] };
}
function featureDiffs(sim, rom) {
  const out = [];
  if (sim.hp !== rom.hp) out.push(`hp ${sim.hp} vs ${rom.hp}`);
  if (sim.status !== rom.status) out.push(`status ${sim.status} vs ${rom.status}`);
  if (sim.toxic !== rom.toxic) out.push(`toxic ${sim.toxic} vs ${rom.toxic}`);
  for (const k of Object.keys(rom.stages)) if ((sim.stages[k] ?? 0) !== rom.stages[k]) out.push(`${k} ${sim.stages[k] ?? 0} vs ${rom.stages[k]}`);
  if (sim.confused !== rom.confused) out.push(`confused ${sim.confused} vs ${rom.confused}`);
  return out;
}

const CHOICE_BAND = 186;
// the engine state for a segment start, from the ROM's snapshot and the choices' readings
function segmentState(ctx, t, entered) {
  const c = t.choice;
  const ov = {};
  for (const side of [0, 1]) {
    const k = K(side), m = t.pre.mons[side], ch = c[side];
    const mon = side ? ctx.opp : ctx.you;
    ov[(side ? "opp" : "your") + "HpPct"] = (m.hp / mon.stats.hp) * 100;
    const st = statusOf(m.status1);
    ov[k + "Status"] = st;
    if (st === "sleep") ov[k + "SleepTurns"] = m.status1 & 7;
    if (m.status1 & 0x80) ov[k + "ToxicCounter"] = (m.status1 >> 8) & 0xf;
    ov[k + "Stages"] = romSide(m).stages;
    ov[k + "PP"] = m.pp.slice(0, mon.moves.length);
    ov[k + "PartyPP"] = m.pp.slice(0, mon.moves.length);
    ov[k + "Confused"] = (m.status2 & 7) !== 0;
    ov[k + "MonFirstTurn"] = entered[side];
    if (ch) {
      if (ch.item === CHOICE_BAND && ch.choiced && ch.choiced !== 0xffff) ov[k + "ChoiceLock"] = moveName(ch.choiced);
      if (ch.encored) ov[k + "EncoredMove"] = moveName(ch.encored);
      if (ch.disabled) ov[k + "DisabledMove"] = moveName(ch.disabled);
      if (ch.taunt) ov[k + "TauntTurns"] = ch.taunt;
    }
  }
  // hidden state the ROM exposes (include/constants/battle.h bits; harness snapshot)
  for (const side of [0, 1]) {
    const k = K(side), m = t.pre.mons[side];
    if (m.status2 & (1 << 24)) ov[k + "SubstituteHP"] = t.pre.substituteHP?.[side] ?? null;   // STATUS2_SUBSTITUTE
    if (m.status2 & (1 << 28)) ov[k + "Cursed"] = true;                                       // STATUS2_CURSED
    if (m.status3 & (1 << 2)) ov[k + "Seeded"] = true;                                        // STATUS3_LEECHSEED
    if (m.status2 & 0xf0000) ov[k + "Attracted"] = true;                                      // STATUS2_INFATUATION
    const ltm = t.pre.lastTakenMove?.[side];
    if (ltm && ltm !== 0xffff) ov[k + "LastTakenMove"] = moveName(ltm);
    const ss = t.pre.sideStatuses[side], tm = t.pre.sideTimers?.[side];
    if (tm) {
      if (ss & 1) ov[k + "ReflectTurns"] = tm.reflect;
      if (ss & 2) ov[k + "LightScreenTurns"] = tm.lightscreen;
      if (ss & 0x20) ov[k + "SafeguardTurns"] = tm.safeguard;
      if (ss & 0x100) ov[k + "MistTurns"] = tm.mist;
      if (ss & 0x10) ov[k + "SpikesLayers"] = tm.spikes;
    }
  }
  const w = t.pre.weather;
  if (w) {
    ov.weatherType = w & 0x7 ? "rain" : w & 0x18 ? "sandstorm" : w & 0x60 ? "sun" : w & 0x80 ? "hail" : null;
    ov.weatherTurns = w & ((1 << 2) | (1 << 4) | (1 << 6)) ? null : t.pre.weatherDuration ?? null;  // *_PERMANENT -> null
  }
  const latch = (c[0] ?? c[1])?.latch ?? t.pre.latch;
  const base = L.buildStartState({ you: ctx.you, opp: ctx.opp, yourHpPct: ov.yourHpPct, oppHpPct: ov.oppHpPct, overrides: ov });
  return { ...base, youPalaceLowHp: !!(latch & 1), oppPalaceLowHp: !!(latch & 2) };
}

const qcFired = (ctx, st, rtn) => {
  const ec = L.effectiveCtx(ctx, st);
  const d = [ec.you, ec.opp].map((m) => itemData(m.item)).find((x) => x && x.holdEffect === "HOLD_EFFECT_QUICK_CLAW");
  return d ? rtn < Math.floor((0xffff * d.param) / 100) : undefined;
};
// your rolled group, exactly (as diff-palace.mjs)
function groupOf(nature, latched, percent) {
  const t = P.NATURE_GROUP_THRESHOLDS[nature];
  const i0 = latched ? 2 : 0;
  for (let i = i0; i < i0 + 2; i++) if (t[i] > percent) return i - i0;
  return P.SUPPORT;
}

const tally = { battles: 0, segments: { exact: 0, resync: 0 }, choices: { exact: 0, resync: 0 }, turns: { exact: 0, resync: 0 },
  div: { exact: [], resync: [] }, throws: [], logP: 0, unchecked: 0, decidedTurns: 0, newcomers: 0, newcomerEot: [] };

for (const f of files) {
  const tr = JSON.parse(fs.readFileSync(f, "utf8"));
  if (tr.error) continue;
  tally.battles++;
  const name = path.basename(f);
  let seg = null; // { key, ctx, cands, kind }
  // last HP seen per party slot, per side (a mon's HP when it next enters)
  const seen = [new Map(), new Map()];
  for (const [ti, t] of tr.turns.entries()) {
    if (!t.post) break;
    for (const s of [0, 1]) seen[s].set(t.pre.partyIndex[s], t.pre.mons[s].hp);
    const key = t.pre.partyIndex.join(",");
    try {
      if (!seg || seg.key !== key) {
        const entered = seg ? [seg.key.split(",")[0] !== String(t.pre.partyIndex[0]), seg.key.split(",")[1] !== String(t.pre.partyIndex[1])] : [true, true];
        const you = L.buildMon(config(tr.player[t.pre.partyIndex[0]])), opp = L.buildFrontierOpponent ? L.buildMon(config(tr.enemy[t.pre.partyIndex[1]])) : null;
        const ctx = { you, opp, exactRoll: true };
        const kind = ti === 0 ? "exact" : "resync";
        // stats: the engine's must equal the game's
        for (const [mon, side] of [[you, 0], [opp, 1]]) {
          const rs = t.pre.mons[side];
          const want = { hp: rs.maxHP, atk: rs.stats[0], def: rs.stats[1], spe: rs.stats[2], spa: rs.stats[3], spd: rs.stats[4] };
          const bad = Object.keys(want).filter((k) => mon.stats[k] !== want[k]);
          if (bad.length) tally.div[kind].push(`${name} T${t.turnCounter} ${K(side)} ${mon.species} stats ${bad.map((k) => `${k} ${mon.stats[k]} vs ${want[k]}`).join(", ")}`);
        }
        seg = { key, ctx, kind, cands: [{ p: 1, st: segmentState(ctx, t, entered) }] };
        tally.segments[kind]++;
      }
      const { ctx, kind } = seg;
      const where = `${name} T${t.turnCounter} (${kind})`;
      const sameAfter = t.post.partyIndex.join(",") === key;
      // a voluntary switch / Roar / Baton Pass this turn: the team layer's job -- end the segment unchecked
      const oppActed = t.choice[1] || null;
      const youActed = t.choice[0] || null;
      const forcedOf = (st, side) => { const k = K(side); return st[k + "Charging"]?.move ?? st[k + "Recharge"]?.move ?? st[k + "Lock"]?.move ?? null; };
      const next = [];
      let pChoice = 0, pTot = 0, nChoices = 0;
      for (const cand of seg.cands) {
        const st = cand.st;
        const rtn = (t.choice[1] ?? t.choice[0])?.randomTurnNumber;
        const qc = rtn != null ? qcFired(ctx, st, rtn) : undefined;
        const yc = P.palaceChoices(ctx, st, "you", { qc: !!qc });
        const oc = P.palaceChoices(ctx, st, "opp", { qc: !!qc });
        const pick = (list, ch, side) => {
          if (!ch) {
            const fm = forcedOf(st, side);
            return fm ? list.filter((x) => x.move === fm) : null; // null: no choice and not forced -> a switch
          }
          const mv = moveName(ch.move);
          const unable = t.unable[side];
          return list.filter((x) => {
            if (x.move !== mv && !(x.loaf && unable)) return false;
            if (unable !== (x.loaf != null)) return false; // palaceUnableToUseMove marks EITHER loaf (battle_util.c:990-1070 set it beside the selection script)
            if (ch.encored) return x.group == null;
            if (side === 0) {
              const nat = natureName(tr.player[t.pre.partyIndex[0]].nature);
              const g = groupOf(nat, !!(ch.latch & 1), ch.percent);
              return x.group === g && (x.loaf ? true : x.move === mv);
            }
            return x.aiRan === (ch.mask !== 0) && (x.loaf ? true : x.move === mv);
          });
        };
        const ys = pick(yc, youActed, 0), os = pick(oc, oppActed, 1);
        if (ys === null || os === null) { next.length = 0; pTot = -1; break; }
        const py = ys.reduce((a, x) => a + x.p, 0), po = os.reduce((a, x) => a + x.p, 0);
        pChoice += cand.p * py * po; pTot += cand.p;
        nChoices = (youActed ? 1 : 0) + (oppActed ? 1 : 0);
        for (const y of ys) for (const o of os) {
          let s = st;
          if (y.aiRan) s = L.aiDecisionState(s, "you");
          if (o.aiRan) s = L.aiDecisionState(s, "opp");
          for (const r of L.resolveTurn(ctx, s, y.move, o.move, { qc, loaf: { you: y.loaf, opp: o.loaf } })) {
            const ns = r.state.yourHpPct > 0 && r.state.oppHpPct > 0 ? P.updateLowHpLatches(ctx, r.state) : r.state;
            next.push({ p: cand.p * y.p * o.p * r.p, st: ns, from: st, label: r.label });
          }
        }
      }
      if (pTot < 0) { tally.unchecked++; seg = null; continue; } // a switch turn
      tally.choices[kind] += nChoices;
      const pc = pTot ? pChoice / pTot : 0;
      if (pc > 0) tally.logP += Math.log(pc);
      else tally.div[kind].push(`${where} choice: you ${youActed ? moveName(youActed.move) : "-"}${t.unable[0] ? " (loaf)" : ""}, opp ${oppActed ? moveName(oppActed.move) : "-"}${t.unable[1] ? " (loaf)" : ""} has P 0`);
      // A mid-turn switch (Baton Pass, Roar, Whirlwind) is the team layer's: the
      // turn is not checked here and the segment ends. Otherwise a side whose
      // mon changed during the turn (idxSeen) fainted and was replaced; the
      // other side is compared feature by feature.
      const TEAM_MOVES = new Set([226, 46, 18]);
      if (t.events.some((v) => TEAM_MOVES.has(v.move)) && t.idxSeen?.some((x) => x.length > 1)) { tally.unchecked++; seg = null; continue; }
      const changed = [0, 1].map((s) => (t.idxSeen ? t.idxSeen[s].length > 1 : t.post.partyIndex[s] !== t.pre.partyIndex[s]));
      const sides = [0, 1].filter((s) => !changed[s]);
      // The engine finding: a replacement after a mid-turn faint enters BEFORE the
      // turn's end-of-turn effects in the game (TRY_FINISH, battle_util.c:638-645)
      // and so takes them (weather, its own status, Leftovers); the engine sends
      // it in after them. Count the turns where that changed the newcomer's HP.
      for (const s of [0, 1]) {
        if (!changed[s] || t.post.partyIndex[s] === t.pre.partyIndex[s]) continue;
        const idx = t.post.partyIndex[s], m = t.post.mons[s];
        const entry = seen[s].get(idx) ?? m.maxHP;
        tally.newcomers++;
        if (m.hp !== entry) tally.newcomerEot.push(`${name} T${t.turnCounter} ${K(s)} ${speciesName(m.species)} entered at ${entry}/${m.maxHP}, ended the turn at ${m.hp}`
          + ` (weather ${t.post.weather ? "yes" : "no"}, status1 ${m.status1}, item ${itemName(m.item)})`);
      }
      const romPost = [romSide(t.post.mons[0]), romSide(t.post.mons[1])];
      const latchPost = t.post.latch;
      const kept = [];
      let closest = null;
      // The battle's last turn: when the knockout decided the battle,
      // gBattleOutcome is set during the move (the faint script's team-lost
      // check) and BattleTurnPassed skips the end-of-turn effects
      // (src/battle_main.c:3960-3966: `if (gBattleOutcome == 0)`). The engine
      // runs them; the outcome is the same. The survivor's HP is not compared then.
      const decided = ti === tr.turns.length - 1 && tr.end === "battle over";
      if (decided) tally.decidedTurns++;
      for (const n of next) {
        const d = [];
        for (const s of sides) {
          const rom = romPost[s], sim = simSide(n.st, s, s ? ctx.opp : ctx.you);
          // a fainted mon: the ROM clears its status and stages at the faint -- compare the faint only
          if (rom.hp === 0) { if (sim.hp !== 0) d.push(`${K(s)} hp ${sim.hp} vs 0`); continue; }
          if (decided && sim.hp > 0 && [0, 1].some((o) => (o ? n.st.oppHpPct : n.st.yourHpPct) <= 0)) {
            d.push(...featureDiffs({ ...sim, hp: rom.hp }, rom).map((x) => `${K(s)} ${x}`));
            continue;
          }
          d.push(...featureDiffs(sim, rom).map((x) => `${K(s)} ${x}`));
        }
        for (const s of [0, 1]) {
          const fainted = (s ? n.st.oppHpPct : n.st.yourHpPct) <= 0;
          // a replaced side must have fainted in the branch; your mon at 0 HP ends the trace unreplaced
          if (changed[s] && !fainted) d.push(`${K(s)} was replaced but did not faint`);
          if (!changed[s] && t.post.mons[s].hp === 0 && !fainted) d.push(`${K(s)} should have fainted`);
        }
        if (d.length === 0) kept.push(n);
        else if (!closest || d.length < closest.d.length) closest = { d, label: n.label };
      }
      tally.turns[kind]++;
      const pKept = kept.reduce((a, n) => a + n.p, 0), pAll = next.reduce((a, n) => a + n.p, 0);
      if (!kept.length) {
        const ev = t.events.map((v) => `${K(v.attacker)}:${moveName(v.move)}`).join(" ");
        tally.div[kind].push(`${where} turn [${ev}] 0/${next.length} branches match the ROM; closest: ${closest?.label} :: ${closest?.d.join("; ")}`);
        seg = null; continue;
      }
      if (VERBOSE) console.log(`  ${where} ok: ${kept.length}/${next.length} branches, P ${(pKept / pAll).toFixed(4)}`);
      if (!sameAfter) { seg = null; continue; }
      // carry forward, HP resynced; merge identical states
      const m = new Map();
      for (const n of kept) {
        const st = { ...n.st, yourHpPct: (t.post.mons[0].hp / ctx.you.stats.hp) * 100, oppHpPct: (t.post.mons[1].hp / ctx.opp.stats.hp) * 100 };
        const k = JSON.stringify(st);
        const e = m.get(k);
        if (e) e.p += n.p / pKept; else m.set(k, { p: n.p / pKept, st });
      }
      seg.cands = [...m.values()];
    } catch (err) {
      tally.throws.push(`${name} T${t.turnCounter}: ${err.message.split(/\r?\n/)[0].slice(0, 160)}`);
      seg = null;
    }
  }
}

// DIFF_JSON=<file>: the raw tally, for runs split one trace per process (memory)
if (process.env.DIFF_JSON) fs.writeFileSync(process.env.DIFF_JSON, JSON.stringify(tally));
console.log(`battles ${tally.battles}; segments exact ${tally.segments.exact}, resync ${tally.segments.resync}`);
for (const kind of ["exact", "resync"]) {
  console.log(`${kind.padEnd(6)}: ${tally.turns[kind]} turns, ${tally.choices[kind]} choices checked, divergences ${tally.div[kind].length}`);
}
console.log(`switch turns left to the team layer (unchecked): ${tally.unchecked}; battle-deciding turns (no end-of-turn in the ROM): ${tally.decidedTurns}; engine throws (named, per position): ${tally.throws.length}`);
console.log(`mid-turn replacements: ${tally.newcomers}; newcomer's HP changed by that turn's end-of-turn effects (game yes, engine no): ${tally.newcomerEot.length}`);
for (const d of tally.newcomerEot.slice(0, 12)) console.log(`  EOT-ON-ENTRY ${d}`);
for (const kind of ["exact", "resync"]) for (const d of tally.div[kind].slice(0, 25)) console.log(`  DIVERGE ${d}`);
for (const d of tally.throws.slice(0, 15)) console.log(`  THROW   ${d}`);
process.exit(tally.div.exact.length + tally.div.resync.length ? 1 : 0);
