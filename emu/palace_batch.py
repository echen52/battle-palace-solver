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


def plan(i):
    r = random.Random(0x9A1ACE + i)
    return {"i": i, "trainer": r.randrange(300), "seed": r.getrandbits(32), "party": ORDERS[r.randrange(len(ORDERS))]}


def one(args):
    p, out = args
    path = os.path.join(out, f"battle-{p['i']:05d}.json")
    if os.path.exists(path): return p["i"], "skip", 0
    t0 = time.time()
    try:
        import palace_harness
        tr = palace_harness.run_battle(p["trainer"], p["seed"], party=p["party"])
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
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    jobs = [(plan(i), a.out) for i in range(a.start, a.start + a.n)]
    with Pool(a.procs) as pool:
        for i, msg, dt in pool.imap_unordered(one, jobs):
            print(f"{i:5d} {msg} ({dt:.1f} s)", flush=True)
