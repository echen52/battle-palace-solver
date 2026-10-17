"""Palace emulator harness (step 1, spike): drive a real Battle Palace battle in
the retail ROM and record, per game turn, what the Palace layer did for both
battlers. Reuses arena-solver/emu (headless mGBA wrapper, party decode, RAM
scripts); only the Palace parts are new.

Recorded per turn, from RAM (addresses via pret's pokeemerald.sym):
  - the low-HP latches: gBattleStruct->palaceFlags bits 0-3 (include/battle.h:401;
    offset 0x92, counted from the struct -- the next field is named field_93)
  - your nature roll, EXACTLY: PlayerChooseMoveInBattlePalace saves gRngValue in
    gBattlePalaceMoveSelectionRngValue just before ChooseMoveAndTargetInBattlePalace
    (src/battle_controller_player.c:2623), whose first RNG call is
    `percent = Random() % 100` (src/battle_gfx_sfx_util.c:115)
  - the AI's group mask: palaceFlags bits 4-7, written only when the AI ran
    (src/battle_gfx_sfx_util.c:160-163); cleared by us before each choice
    (read elsewhere only by the doubles AI, battle_ai_script_commands.c:481)
  - palaceUnableToUseMove: gProtectStructs[b] bit 20 (include/battle.h:104-125)
  - chosen moves (gChosenMoveByBattler) and the moves executed

usage: python palace_harness.py TRAINER_ID SEED [OUT.json]
"""
import json, os, shutil, struct, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ARENA_EMU = os.path.normpath(os.path.join(HERE, "..", "..", "arena-solver", "emu"))
sys.path.insert(0, ARENA_EMU)
from emu import Emu  # noqa: E402
from harness import decode_party_mon, battle_mon, Harness as ArenaHarness  # noqa: E402

SAVE = os.path.join(ARENA_EMU, "work", "palace-lobby.sav")
OVERWORLD = os.path.join(ARENA_EMU, "work", "overworld.state")
WORK = os.path.join(HERE, "work")

PALACE_FLAGS = 0x92            # offsetof(struct BattleStruct, palaceFlags)
PROTECT_STRIDE = 16            # sizeof(struct ProtectStruct): 4 + 4 + 4 + 1 + 1, padded
PALACE_UNABLE_BIT = 1 << 20    # ProtectStruct word 0, bit 20
DISABLE_STRIDE = 0x1C          # sizeof(struct DisableStruct): sym size 0x70 / 4 battlers
CHOICED_MOVE = 0xC8            # offsetof(struct BattleStruct, choicedMove), counted from palaceFlags 0x92
BATTLE_TYPE_PALACE = 1 << 17   # include/constants/battle.h:76
SPECIAL_BATTLE_PALACE = 4      # include/constants/battle_frontier.h:40
VAR_FRONTIER_BATTLE_MODE = 0x40CE
SPECIAL_DO_SPECIAL_TRAINER_BATTLE = 239


def rng_next(x):
    """Random() (src/random.c): gRngValue = 1103515245 * x + 24691; returns the high 16 bits."""
    x = (1103515245 * x + 24691) & 0xFFFFFFFF
    return x, x >> 16


class PalaceHarness:
    def __init__(self, save_copy):
        self.e = e = Emu(save_copy)
        e.core.load_raw_state(open(OVERWORLD, "rb").read())
        assert e.in_overworld(), "not in the overworld"
        self.fn_action = e.sym("HandleInputChooseAction", near=0x08057000) & ~1

    # RAM script in gStringVar4 (as arena-solver/emu/harness.py run_script)
    def run_script(self, script):
        e, S = self.e, self.e.sym
        e.write(S("gStringVar4"), script)
        ctx = S("sGlobalScriptContext")
        e.w8(ctx, 0); e.w8(ctx + 1, 1); e.w32(ctx + 8, S("gStringVar4"))
        e.w32(ctx + 92, S("gScriptCmdTable")); e.w32(ctx + 96, S("gScriptCmdTableEnd"))
        e.w8(S("sGlobalScriptContextStatus"), 0)

    def set_party(self, slots):
        """Keep exactly these party slots, in this order; zero the rest
        (ZeroMonData = 100 zero bytes) and set gPlayerPartyCount."""
        e, S = self.e, self.e.sym
        base = S("gPlayerParty")
        raws = [e.read(base + 100 * s, 100) for s in slots]
        for i in range(6):
            e.write(base + 100 * i, raws[i] if i < len(raws) else bytes(100))
        e.w8(S("gPlayerPartyCount"), len(raws))

    def give_mon(self, species, item, ability_num, moves):
        """arena-solver's give_mon (givemon at Lv50: CreateMon with a random
        personality, so a random nature, and the GAME computes the stats; then
        the ability bit and moves set in place). It uses only .e and .run_script."""
        return ArenaHarness.give_mon(self, species, item, ability_num, moves)

    def start_palace_battle(self, trainer_id, seed):
        """DoSpecialTrainerBattle(SPECIAL_BATTLE_PALACE) (src/battle_tower.c), singles, Lv50."""
        e, S = self.e, self.e.sym
        assert e.r32(S("gSpecials") + 4 * SPECIAL_DO_SPECIAL_TRAINER_BATTLE) & ~1 == S("DoSpecialTrainerBattle") & ~1
        sb2 = e.r32(S("gSaveBlock2Ptr"))
        e.w8(sb2 + 0xCA9, e.r8(sb2 + 0xCA9) & ~3)  # frontier.lvlMode = FRONTIER_LVL_50
        e.w16(S("gTrainerBattleOpponent_A"), trainer_id)
        e.w32(S("gRngValue"), seed)
        # setvar VAR_FRONTIER_BATTLE_MODE, 0; setvar VAR_0x8004, 4; special 239; waitstate; end
        script = (bytes([0x16]) + struct.pack("<HH", VAR_FRONTIER_BATTLE_MODE, 0)
                  + bytes([0x16]) + struct.pack("<HH", 0x8004, SPECIAL_BATTLE_PALACE)
                  + bytes([0x25]) + struct.pack("<H", SPECIAL_DO_SPECIAL_TRAINER_BATTLE) + bytes([0x27, 0x02]))
        self.run_script(script)
        for _ in range(600):
            e.frames(1)
            if not e.in_overworld(): break
        assert e.r32(S("gBattleTypeFlags")) & BATTLE_TYPE_PALACE, "not a Palace battle"

    # reads
    def bs(self): return self.e.r32(self.e.sym("gBattleStruct"))
    def palace_flags(self): return self.e.r8(self.bs() + PALACE_FLAGS)
    def unable(self, b): return bool(self.e.r32(self.e.sym("gProtectStructs") + PROTECT_STRIDE * b) & PALACE_UNABLE_BIT)
    def chosen(self, b): return self.e.r16(self.e.sym("gChosenMoveByBattler") + 2 * b)
    def controller(self): return self.e.r32(self.e.sym("gBattlerControllerFuncs")) & ~1
    def battle_over(self): return self.e.r8(self.e.sym("gBattleOutcome")) != 0
    def turn_counter(self): return self.e.r8(self.e.sym("gBattleResults") + 0x13)
    def party_index(self, b): return self.e.r16(self.e.sym("gBattlerPartyIndexes") + 2 * b)

    def snapshot(self):
        e, S = self.e, self.e.sym
        return {"frame": e.core.frame_counter, "rng": e.r32(S("gRngValue")),
                "mons": [battle_mon(e, 0), battle_mon(e, 1)],
                "partyIndex": [self.party_index(0), self.party_index(1)],
                "latch": self.palace_flags() & 0xF,
                "weather": e.r16(S("gBattleWeather")),
                # struct WishFutureKnock (include/battle.h:164-174): u8 weatherDuration at +40
                "weatherDuration": e.r8(S("gWishFutureKnock") + 40),
                "sideStatuses": [e.r16(S("gSideStatuses")), e.r16(S("gSideStatuses") + 2)],
                # struct SideTimer (include/battle.h:149-162), 12 bytes a side
                "sideTimers": [{"reflect": e.r8(S("gSideTimers") + 12 * s), "lightscreen": e.r8(S("gSideTimers") + 12 * s + 2),
                                "mist": e.r8(S("gSideTimers") + 12 * s + 4), "safeguard": e.r8(S("gSideTimers") + 12 * s + 6),
                                "spikes": e.r8(S("gSideTimers") + 12 * s + 10)} for s in (0, 1)],
                # DisableStruct.substituteHP (+0xA)
                "substituteHP": [e.r8(S("gDisableStructs") + DISABLE_STRIDE * b + 0xA) for b in (0, 1)],
                # gBattleStruct->lastTakenMove (offset 0x98, a u16 per battler): what Mirror Move copies
                "lastTakenMove": [e.r16(self.bs() + 0x98 + 2 * b) for b in (0, 1)]}

    def send_next(self, limit=3000):
        """In the party menu opened for a fainted mon: choose a healthy mon and
        SHIFT it in. The selection reads gPartyMenu.slotId (struct PartyMenu,
        include/party_menu.h:9-21: two pointers, a bitfield byte, then s8 slotId
        at +9), so set it and press A (the selection menu) then A (SHIFT, its
        first item). A slot the game refuses (the fainted mon) leaves the menu
        up; try the next. True once the battle is back on BattleMainCB2."""
        e, S = self.e, self.e.sym
        main = S("BattleMainCB2") & ~1
        upd = S("CB2_UpdatePartyMenu") & ~1
        for _ in range(600):           # wait for the menu to finish opening
            if (e.callback2() & ~1) == upd: break
            e.frames(1)
        e.frames(30)
        party_n = e.r8(S("gPlayerPartyCount"))
        for slot in range(1, party_n):
            e.w8(S("gPartyMenu") + 9, slot)
            e.frames(2, ("A",)); e.frames(20)
            e.frames(2, ("A",)); e.frames(20)
            for _ in range(limit):
                if (e.callback2() & ~1) == main: return True
                if (e.callback2() & ~1) == upd and _ > 120: break  # still in the menu: refused
                e.frames(1)
            # clear a refusal message / submenu and try the next slot
            for _ in range(3): e.frames(2, ("B",)); e.frames(15)
        return False

    def choose_fight(self):
        e, S = self.e, self.e.sym
        e.w8(S("gActionSelectionCursor"), 0)  # FIGHT: in the Palace the game then picks the move
        e.frames(2, ("A",)); e.frames(2)

    def play(self, trace, max_turns=300, limit=2_000_000):
        """One frame loop over the whole battle. A game turn opens when
        gBattleResults.battleTurnCounter ticks (BattleTurnPassed, after the end-turn
        effects): its "pre" snapshot is taken then, and the AI-mask nibble is
        cleared, so a nibble seen when a battler's choice appears was written by
        THAT battler's AI run (src/battle_gfx_sfx_util.c:160-163). Per battler the
        choice is recorded in the frame gChosenMoveByBattler becomes nonzero.
        FIGHT is pressed whenever the action menu is up. Ends when the battle is
        over or your active mon faints (the replacement menu is not driven yet)."""
        e, S = self.e, self.e.sym
        run_actions = S("RunTurnActionsFunctions") & ~1
        counter = self.turn_counter()
        turns = trace["turns"]

        def open_turn(first=False):
            # Not on the battle's first turn: palaceFlags is 0 at battle start
            # (src/battle_main.c:3138) and the opponent may ALREADY have chosen
            # while we waited for the action menu -- clearing would erase its mask.
            if not first: e.w8(self.bs() + PALACE_FLAGS, self.palace_flags() & 0xF)
            turns.append({"turnCounter": self.turn_counter(), "pre": self.snapshot(), "events": [],
                          "choice": [None, None], "unable": [False, False],
                          # every party slot seen in, per battler, during the turn: a mid-turn
                          # switch (Baton Pass, Roar, a faint and replacement) shows here even
                          # when the same mon is back in by the turn's end
                          "idxSeen": [[self.party_index(0)], [self.party_index(1)]]})

        open_turn(first=True)
        last_ev, pressed_at = None, -100
        # every flip of a low-HP latch bit, with the battler's state in that frame:
        # a set must come from a checkpoint at <= half HP, a clear from a
        # switch-out or faint (src/battle_main.c:3240, 3335)
        trace["latchFlips"] = flips = []
        latch_prev = self.palace_flags() & 0xF
        for i in range(limit):
            t = turns[-1]
            lf = self.palace_flags() & 0xF
            if lf != latch_prev:
                for b in (0, 1):
                    if (lf ^ latch_prev) >> b & 1:
                        bm = battle_mon(e, b)
                        flips.append({"turn": len(turns) - 1, "b": b, "to": lf >> b & 1, "hp": bm["hp"], "maxHP": bm["maxHP"],
                                      "status1": bm["status1"], "species": bm["species"], "partyIndex": self.party_index(b),
                                      "frame": e.core.frame_counter})
                latch_prev = lf
            for b in (0, 1):
                mv = self.chosen(b)
                if mv and t["choice"][b] is None:
                    bm = battle_mon(e, b)
                    c = {"move": mv, "mask": self.palace_flags() >> 4, "latch": self.palace_flags() & 0xF,
                         "pp": bm["pp"], "moves": bm["moves"], "hp": bm["hp"], "status1": bm["status1"],
                         "randomTurnNumber": e.r16(S("gRandomTurnNumber")), "frame": e.core.frame_counter,
                         # gDisableStructs[b].encoredMove (struct DisableStruct, 28 bytes, u16 at +6):
                         # an Encored turn is forced before the controller is asked
                         # (src/battle_main.c:4192-4198), so no Palace choice ran
                         "encored": e.r16(S("gDisableStructs") + DISABLE_STRIDE * b + 6),
                         # what CheckMoveLimitations reads (src/battle_util.c:1095-1122), so the
                         # diff can rebuild the fallback's usable set: Choice lock
                         # (gBattleStruct->choicedMove[b], offset 0xC8, checked against a CB turn),
                         # Disable (DisableStruct +4), Taunt (DisableStruct +0x13, low nibble)
                         "choiced": e.r16(self.bs() + CHOICED_MOVE + 2 * b),
                         "disabled": e.r16(S("gDisableStructs") + DISABLE_STRIDE * b + 4),
                         "taunt": e.r8(S("gDisableStructs") + DISABLE_STRIDE * b + 0x13) & 0xF,
                         "status2": bm["status2"], "item": bm["item"]}
                    if b == 0:
                        sel = e.r32(S("gBattlePalaceMoveSelectionRngValue"))
                        c["selRng"] = sel
                        c["percent"] = rng_next(sel)[1] % 100
                    t["choice"][b] = c
                if self.unable(b): t["unable"][b] = True
                pi = self.party_index(b)
                if pi not in t["idxSeen"][b]: t["idxSeen"][b].append(pi)
            if e.r32(S("gBattleMainFunc")) & ~1 == run_actions:
                cur = (e.r8(S("gBattlerAttacker")), e.r16(S("gCurrentMove")))
                if cur != last_ev and cur[1] != 0:
                    t["events"].append({"attacker": cur[0], "move": cur[1]})
                last_ev = cur
            c = self.turn_counter()
            if c != counter:
                counter, last_ev = c, None
                t["post"] = self.snapshot()
                if len(turns) >= max_turns: return "cap"
                open_turn()
                continue
            if self.battle_over():
                t["post"] = self.snapshot(); return "battle over"
            # Your mon fainted: the game asks for a replacement right after the
            # action that KO'd it -- Cmd_end -> B_ACTION_TRY_FINISH ->
            # HandleFaintedMonActions -> BattleScript_HandleFaintedMon's
            # openpartyscreen (src/battle_util.c:638-645), BEFORE the turn's
            # end-of-turn effects -- by leaving BattleMainCB2 for the party menu.
            # Record that mid-turn state, send in the next healthy mon, and play on.
            if battle_mon(e, 0)["hp"] == 0 and (e.callback2() & ~1) != (S("BattleMainCB2") & ~1):
                t.setdefault("midFaint", []).append(self.snapshot())
                if not self.send_next():
                    t["post"] = self.snapshot(); return "your mon fainted (no replacement driven)"
                continue
            if self.controller() == self.fn_action and i - pressed_at > 30:
                self.choose_fight(); pressed_at = i
                continue
            e.frames(1, ("A",) if i % 8 == 0 else ())
        raise RuntimeError("battle did not finish within limit")


def run_battle(trainer_id, seed, party=(1, 2, 3), out=None, give=None, give_seed=0):
    """party: the save's slots to keep, in order. give: instead, a list of
    {species, item, abilityNum, moves} created in the game (random natures);
    give_seed seeds the RNG givemon's CreateMon draws from."""
    os.makedirs(WORK, exist_ok=True)
    save_copy = os.path.join(WORK, f"save-{trainer_id}-{seed:08x}-{os.getpid()}.sav")
    shutil.copyfile(SAVE, save_copy)
    h = PalaceHarness(save_copy)
    if give:
        h.set_party([])
        h.e.w32(h.e.sym("gRngValue"), give_seed)
        for g in give: h.give_mon(g["species"], g["item"], g["abilityNum"], g["moves"])
        party = tuple(range(len(give)))
    else:
        h.set_party(list(party))
    player = [decode_party_mon(h.e.read(h.e.sym("gPlayerParty") + 100 * i, 100)) for i in range(len(party))]
    h.start_palace_battle(trainer_id, seed)
    enemy = [decode_party_mon(h.e.read(h.e.sym("gEnemyParty") + 100 * i, 100)) for i in range(3)]
    e = h.e
    for _ in range(30000):
        if h.controller() == h.fn_action or h.battle_over(): break
        e.frames(1, ("A",) if _ % 8 == 0 else ())
    trace = {"trainer": trainer_id, "seed": seed, "player": player, "enemy": enemy, "turns": []}
    trace["end"] = h.play(trace)
    trace["outcome"] = e.r8(e.sym("gBattleOutcome"))
    if out: json.dump(trace, open(out, "w"), indent=1)
    return trace  # the save copy stays open in the core until exit; work/ is scratch


if __name__ == "__main__":
    tid = int(sys.argv[1]) if len(sys.argv) > 1 else 250
    seed = int(sys.argv[2], 0) if len(sys.argv) > 2 else 0x1234
    out = sys.argv[3] if len(sys.argv) > 3 else os.path.join(WORK, "spike.json")
    tr = run_battle(tid, seed, out=out)
    print("turns", len(tr["turns"]), "end", tr["end"], "outcome", tr["outcome"])
    for t in tr["turns"]:
        pre, post = t["pre"], t.get("post", t["pre"])
        ch = [(c["move"], hex(c["mask"]), c.get("percent")) if c else None for c in t["choice"]]
        print(f" T{t['turnCounter']}", "mons", [m["species"] for m in pre["mons"]], "hp", [m["hp"] for m in pre["mons"]], "->", [m["hp"] for m in post["mons"]],
              "latch", pre["latch"], "->", post["latch"], "choice(move,mask,roll)", ch, "unable", t["unable"],
              "events", [(v["attacker"], v["move"]) for v in t["events"]])
