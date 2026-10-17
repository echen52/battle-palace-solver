"""N real Battle Palace battles in parallel processes, one trace each.

Battle i draws, from a seeded generator (reproducible): a Frontier trainer
0..299 (every IV band), an RNG seed, and an order of the save's three level-50
mons (Metagross / Latios / Suicune), so each leads in turn.

usage: python palace_batch.py N [--start K] [--procs P] [--out DIR]
"""
import argparse, json, os, random, time, traceback
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
ORDERS = [(1, 2, 3), (2, 3, 1), (3, 1, 2), (1, 3, 2), (2, 1, 3), (3, 2, 1)]


LEFTOVERS, LUM, CHOICE_BAND = 200, 141, 186
# --given: mons CREATED in the game (random natures), with move groups chosen so
# the fallback's Support bug (src/battle_gfx_sfx_util.c:199-243) changes which
# moves can be picked. Groups (palace.js): A attack, D defense, S support.
GIVEN = [
    # 2A 0D 2S -- a Defense roll: intended all 4, actual (bug) the 2 Attack moves
    {"species": 143, "item": LEFTOVERS, "abilityNum": 0, "moves": [34, 89, 92, 86]},    # Snorlax: Body Slam, Earthquake, Toxic, Thunder Wave
    # 1A 0D 3S -- a Defense roll: intended the 3 Support moves, actual (bug) all 4
    {"species": 242, "item": LEFTOVERS, "abilityNum": 0, "moves": [69, 92, 86, 47]},    # Blissey: Seismic Toss, Toxic, Thunder Wave, Sing
    # 1A 3D 0S -- a Support roll: Defense only (bug or not)
    {"species": 197, "item": LEFTOVERS, "abilityNum": 0, "moves": [185, 164, 156, 347]}, # Umbreon: Faint Attack, Substitute, Rest, Calm Mind
    # 2A 1D 1S -- no empty group while PP lasts
    {"species": 94, "item": LUM, "abilityNum": 0, "moves": [85, 8, 195, 212]},           # Gengar: Thunderbolt, Ice Punch, Perish Song, Mean Look
    # 3A 1D 0S -- a Support roll: Attack only
    {"species": 121, "item": LEFTOVERS, "abilityNum": 0, "moves": [57, 94, 85, 105]},    # Starmie: Surf, Psychic, Thunderbolt, Recover
    # 1A 0D 3S -- as Blissey
    {"species": 227, "item": LEFTOVERS, "abilityNum": 0, "moves": [65, 191, 46, 92]},    # Skarmory: Drill Peck, Spikes, Roar, Toxic
    # Choice Band, 2A 1D 1S -- locked picks loaf ("escape")
    {"species": 143, "item": CHOICE_BAND, "abilityNum": 0, "moves": [34, 89, 174, 156]}, # Snorlax: Body Slam, Earthquake, Curse, Rest
]


def plan(i, given=False):
    r = random.Random(0x9A1ACE + i)
    p = {"i": i, "trainer": r.randrange(300), "seed": r.getrandbits(32), "party": ORDERS[r.randrange(len(ORDERS))]}
    if given:
        p["give"] = r.sample(range(len(GIVEN)), 3)
        p["giveSeed"] = r.getrandbits(32)
    return p


def one(args):
    p, out = args
    path = os.path.join(out, f"battle-{p['i']:05d}.json")
    if os.path.exists(path): return p["i"], "skip", 0
    t0 = time.time()
    try:
        import palace_harness
        give = [GIVEN[k] for k in p["give"]] if "give" in p else None
        tr = palace_harness.run_battle(p["trainer"], p["seed"], party=p["party"], give=give, give_seed=p.get("giveSeed", 0))
        tr["plan"] = p
        json.dump(tr, open(path, "w"))
        return p["i"], f"{tr['end']}, {len(tr['turns'])} turns", time.time() - t0
    except Exception:
        json.dump({"plan": p, "error": traceback.format_exc()}, open(path.replace(".json", ".error.json"), "w"))
        return p["i"], "ERROR", time.time() - t0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("n", type=int)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--procs", type=int, default=4)
    ap.add_argument("--out", default=os.path.join(HERE, "traces"))
    ap.add_argument("--given", action="store_true", help="created mons with random natures (GIVEN) instead of the save's")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    jobs = [(plan(i, a.given), a.out) for i in range(a.start, a.start + a.n)]
    with Pool(a.procs) as pool:
        for i, msg, dt in pool.imap_unordered(one, jobs):
            print(f"{i:5d} {msg} ({dt:.1f} s)", flush=True)
