// ── sim/policy.mjs ─────────────────────────────────────────────────────────
// The streak sim's choices: the shared rules live in engine/policy.js (the
// page uses them too); this adds the first-turn numbers against the
// opponent's REAL team (engine/battle.js: its switches and replacement).
import * as Bt from "../engine/battle.js";
import { turnStats } from "../engine/policy.js";

export { chooseLever, chooseLeverOld, BAND, W_LOST, W_LOW, trade, tiedWithBest, tieBreak } from "../engine/policy.js";

// The first turn after sending mon j in at position s (your mon fainted):
// the chance the mon in front is KO'd before it acts, the expected damage
// dealt to it and lost by j (shares of max HP), and the chance j ends the
// turn alive in the Palace low-HP row. Exact rolls, no sampling.
export function firstTurnStats(B, s, j) {
  const B2 = { ...B, rollSample: null, exactRoll: true, labels: true };
  // the most likely result of sending j in (the pending end of turn included);
  // one that already decides the battle has no first turn to measure
  const top = Bt.replaceYoursDist(B2, s, j).reduce((a, x) => (x.p > a.p ? x : a));
  if (top.outcome) return { j, pKO: top.outcome === "win" ? 1 : 0, dmg: 0, lost: top.outcome === "win" ? 0 : 1, pLow: 0, choice: /^Choice /.test(B.team[j].item ?? "") };
  const sIn = top.state;
  const slot = sIn.oppActive;
  const oppHpAfter = (st) => (st.oppActive === slot ? st.oppHpPct : (st.oppBench[slot]?.hpPct ?? 0));
  return { j, ...turnStats(Bt.battleTurn(B2, sIn, "stay"), sIn, B.team[j], oppHpAfter) };
}
