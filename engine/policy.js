// ── engine/policy.js ───────────────────────────────────────────────────────
// What to DO with a solve's numbers -- shared by the streak sim
// (sim/policy.mjs, sim/streak.mjs) and the page (site/ui-logic.js). Pure, no
// Node or DOM APIs.
//
// 1. Stay unless a switch is CLEARLY better (user, 2026-10-07, after reading
//    the loss traces): a switch gives the opponent a free hit and drops your
//    mon's boosts, so the best switch must beat stay by more than both 95%
//    margins (best.score - best.margin > stay.score + stay.margin); a tie
//    inside the noise stays. stayBias false: the old rule (highest average).
//
// 2. The replacement after a faint (user, 2026-10-07): each candidate is
//    solved; one whose score beats every other by both margins goes in. The
//    candidates whose range overlaps the best's are re-solved with more time
//    (the caller), and if still tied, decided by the first turn, in the user's
//    order (revised 2026-10-07: a, then HP lost weighed against damage dealt,
//    then the Choice item):
//      a. the chance to KO the mon in front before it acts (speed, the moves
//         the Palace actually picks, accuracy, rolls, crits -- the exact
//         turn); candidates within BAND of the best stay in;
//      b. the trade: damage dealt (share of the foe's max HP) minus W_LOST x
//         HP lost (share of its own) minus W_LOW x the chance it ends the turn
//         in the Palace low-HP row (palace.js lowHpCheck: HP <= max/2,
//         latched -- its nature's move odds change for good). HP counts for
//         more than damage (user: "HP is more valuable since the behavior
//         changes at low HP"); within BAND of the best stay in;
//      c. a mon without a Choice item over one with (it won't be locked in for
//         the next opponent);
//      then the higher solver score.

import * as T from "./team.js";

// levers: [{ score, margin, pKOFirst }] in the order of actions; returns
// { index, top, held, tie } -- held: the top lever was a switch overruled by
// stay; tie: rule a decided between levers tied at the top.
//
// Ties at the top (user, 2026-10-14, battle 136 turns 16 and 20): when every
// rollout of a lever wins, its margin is 0 and its score is 1 only up to float
// rounding (root.score + open x 1), so 1.0000000000000002 vs 0.9999999999999998
// counted as "clearly better" and switched Metagross out one hit from the KO.
// (1) EPS: scores within EPS are equal -- "clearly better" must beat stay by
// more than EPS too. (2) Levers tied with the top (within EPS) are decided by
// rule a above: the exact first turn's KO chance (pKOFirst), BAND wide; stay
// wins inside the band, then the top lever. tieKO false: no rule a.
export const EPS = 1e-9;
// The rule before 2026-10-14, for side-by-side runs (sim/streak.mjs --tie off).
export function chooseLeverOld(levers, actions, { stayBias = true } = {}) {
  const top = levers.reduce((bi, l, i) => (l.score > levers[bi].score ? i : bi), 0);
  const stayI = actions.indexOf("stay");
  if (!stayBias || stayI < 0 || top === stayI) return { index: top, top, held: false, tie: false };
  const b = levers[top], st = levers[stayI];
  const clearly = b.score - (b.margin ?? 0) > st.score + (st.margin ?? 0);
  return clearly ? { index: top, top, held: false, tie: false } : { index: stayI, top, held: true, tie: false };
}
export function chooseLever(levers, actions, { stayBias = true, tieKO = true } = {}) {
  const top = levers.reduce((bi, l, i) => (l.score > levers[bi].score ? i : bi), 0);
  const stayI = actions.indexOf("stay");
  if (stayBias && stayI >= 0 && top !== stayI) {
    const b = levers[top], st = levers[stayI];
    const clearly = b.score - (b.margin ?? 0) > st.score + (st.margin ?? 0) + EPS;
    if (!clearly) return { index: stayI, top, held: true, tie: false };
  }
  const tied = levers.map((l, i) => i).filter((i) => levers[i].score >= levers[top].score - EPS);
  if (!tieKO || tied.length < 2) return { index: top, top, held: false, tie: false };
  const ko = (i) => levers[i].pKOFirst ?? 0;
  const best = Math.max(...tied.map(ko));
  const pool = tied.filter((i) => ko(i) >= best - BAND);
  const index = pool.includes(stayI) ? stayI : pool.includes(top) ? top : pool[0];
  return { index, top, held: index === stayI && top !== stayI, tie: index !== top };
}

export const BAND = 0.05, W_LOST = 1.5, W_LOW = 0.2;
export const trade = (x, { wLost = W_LOST, wLow = W_LOW } = {}) => x.dmg - wLost * x.lost - wLow * x.pLow;

// cands: [{ j, value, margin }] -> the j's tied with the best (ranges overlap)
export function tiedWithBest(cands) {
  const best = cands.reduce((a, c) => (c.value > a.value ? c : a));
  return cands.filter((c) => c === best || c.value + (c.margin ?? 0) >= best.value - (best.margin ?? 0)).map((c) => c.j);
}

// stats: [{ j, value, pKO, dmg, lost, pLow, choice }] (the tied candidates)
// -> { j, step } -- step: the rule that decided ("a", "b", "c" or "score")
export function tieBreak(stats, weights = {}) {
  let pool = stats.map((x) => ({ ...x, trade: trade(x, weights) }));
  const keep = (key) => { const top = Math.max(...pool.map((x) => x[key])); pool = pool.filter((x) => x[key] >= top - BAND); };
  const one = (step) => (pool.length === 1 ? { j: pool[0].j, step } : null);
  let r;
  keep("pKO"); if ((r = one("a"))) return r;
  keep("trade"); if ((r = one("b"))) return r;
  if (pool.some((x) => !x.choice) && pool.some((x) => x.choice)) { pool = pool.filter((x) => !x.choice); if ((r = one("c"))) return r; }
  return { j: pool.reduce((a, x) => (x.value > a.value ? x : a)).j, step: "score" };
}

// The first-turn numbers from one turn's outcomes (computed with labels on):
// sIn is the position with mon j just sent in; oppHpAfter(state) reads the
// HP of the mon that was in front (it may have been replaced by then).
export function turnStats(results, sIn, mon, oppHpAfter) {
  const oppHp0 = sIn.oppHpPct, myHp0 = sIn.yourHpPct;
  // already in (or due for) the low-HP row on entry: not this turn's doing
  const lowAlready = !!sIn.youPalaceLowHp || Math.round((myHp0 * mon.stats.hp) / 100) <= Math.floor(mon.stats.hp / 2);
  let pKO = 0, dmg = 0, lost = 0, pLow = 0;
  for (const r of results) {
    const st = r.state, oppHp = oppHpAfter(st);
    if (oppHp <= 0 && /opp never acts/.test(r.label ?? "")) pKO += r.p;
    dmg += (r.p * (oppHp0 - Math.max(0, oppHp))) / 100;
    lost += (r.p * Math.max(0, myHp0 - Math.max(0, st.yourHpPct))) / 100;
    if (!lowAlready && st.yourHpPct > 0 && st.youPalaceLowHp) pLow += r.p;
  }
  return { pKO, dmg, lost, pLow, choice: /^Choice /.test(mon.item ?? "") };
}

// The same against the one mon in front only (the page: its teammates are
// not known): sIn = the position with j already in; exact rolls.
export function firstTurnStatsTeam(tctx, sIn, j) {
  const t = { ...tctx, rollSample: null, exactRoll: true, labels: true };
  return { j, ...turnStats(T.teamTurn(t, sIn, "stay"), sIn, tctx.team[j], (st) => st.oppHpPct) };
}
