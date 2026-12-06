import { describe, it, expect } from "vitest";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import {
  CombatantState,
  applyProtocolLine,
  mergeActiveHpSnapshot,
  parseHpCondition,
  withExactHpMod,
} from "../src/lib/battle-hp";
import {
  DEFAULT_EVENT_RULES,
  SUPPORTED_FORMATS,
  buildPokemonSet,
} from "../src/lib/movesets";

describe("Battle HP exact representation & two-perspective consistency", () => {
  it("appends Exact HP Mod cleanly across all supported formats", () => {
    for (const fmt of SUPPORTED_FORMATS) {
      const modded = withExactHpMod(fmt.id);
      expect(modded).toContain("Exact HP Mod");
      expect(withExactHpMod(modded)).toBe(modded);
    }
  });

  it("synchronizes identical exact HP across p1 and p2 for deployment, attacks, healing, recoil, switching, fainting, and preserves hidden opponent moves", async () => {
    const p1Team = [
      buildPokemonSet(
        "snorlax",
        ["Double-Edge", "Rest", "Body Slam", "Earthquake"],
        DEFAULT_EVENT_RULES,
        "Thick Fat",
      ),
      buildPokemonSet(
        "sylveon",
        ["Moonblast", "Wish", "Protect", "Hyper Voice"],
        DEFAULT_EVENT_RULES,
        "Pixilate",
      ),
    ];
    const p2Team = [
      buildPokemonSet(
        "blissey",
        ["Soft-Boiled", "Seismic Toss", "Protect", "Flamethrower"],
        DEFAULT_EVENT_RULES,
        "Natural Cure",
      ),
      buildPokemonSet(
        "haxorus",
        ["Outrage", "Earthquake", "Dragon Dance", "Iron Head"],
        DEFAULT_EVENT_RULES,
        "Mold Breaker",
      ),
    ];

    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    const states: Record<"p1" | "p2", CombatantState> = {
      p1: { lastRevision: 0, lastEventId: 0 },
      p2: { lastRevision: 0, lastEventId: 0 },
    };
    const rawChunks: Record<"p1" | "p2", string[]> = { p1: [], p2: [] };

    const readers = (["p1", "p2"] as const).map((slot) =>
      (async () => {
        let evId = 0;
        for await (const chunk of streams[slot]) {
          rawChunks[slot].push(chunk);
          evId++;
          for (const line of chunk.split("\n")) {
            states[slot] = applyProtocolLine(states[slot], line, {
              eventId: evId,
            });
          }
        }
      })(),
    );
    for (const k of ["omniscient", "spectator", "p3", "p4"] as const) {
      void (async () => {
        for await (const _ of streams[k]) void _;
      })();
    }

    // Turn 1: Snorlax uses Double-Edge (deals damage + recoil), Blissey uses Seismic Toss
    // Turn 2: Blissey uses Soft-Boiled (heals exact HP from 95/341), Snorlax uses Body Slam
    // Turn 3: p1 switches to Sylveon, p2 switches to Haxorus (different exact max HP!)
    await stream.write(
      `>start ${JSON.stringify({ formatid: withExactHpMod("gen9ou"), seed: [21, 22, 23, 24] })}\n` +
        `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(p1Team) })}\n` +
        `>player p2 ${JSON.stringify({ name: "Leader", team: Teams.pack(p2Team) })}\n` +
        `>p1 team 12\n>p2 team 12\n` +
        `>p1 move 1\n>p2 move 2\n` +
        `>p1 move 3\n>p2 move 1\n` +
        `>p1 switch 2\n>p2 switch 2\n` +
        `>forcetie`,
    );
    await Promise.all(readers);

    // 1. Both sides see IDENTICAL exact HP for both active Pokémon (never 100/100 normalized!)
    expect(states.p1.p1?.name).toBe("Sylveon");
    expect(states.p2.p1?.name).toBe("Sylveon");
    expect(states.p1.p2?.name).toBe("Haxorus");
    expect(states.p2.p2?.name).toBe("Haxorus");

    expect(states.p1.p1?.maxHp).toBeGreaterThan(100);
    expect(states.p1.p2?.maxHp).toBeGreaterThan(100);
    expect(states.p1.p1?.maxHp).not.toBe(states.p1.p2?.maxHp);

    expect(states.p1.p1?.currentHp).toBe(states.p2.p1?.currentHp);
    expect(states.p1.p1?.maxHp).toBe(states.p2.p1?.maxHp);
    expect(states.p1.p2?.currentHp).toBe(states.p2.p2?.currentHp);
    expect(states.p1.p2?.maxHp).toBe(states.p2.p2?.maxHp);

    // 2. Verify Turn 1 Snorlax recoil + Blissey damage & Soft-Boiled heal appeared with EXACT denominators on BOTH streams
    const p1All = rawChunks.p1.join("\n");
    const p2All = rawChunks.p2.join("\n");
    expect(p1All).toMatch(/\|-damage\|p2a: Blissey\|\d+\/\d{3}/);
    expect(p2All).toMatch(/\|-damage\|p2a: Blissey\|\d+\/\d{3}/);
    expect(p1All).toMatch(/\|-heal\|p2a: Blissey\|\d+\/\d{3}/);
    expect(p2All).toMatch(/\|-heal\|p2a: Blissey\|\d+\/\d{3}/);
    expect(p1All).toMatch(/\|-damage\|p1a: Snorlax\|\d+\/\d{3}\|\[from\] Recoil/);
    expect(p2All).toMatch(/\|-damage\|p1a: Snorlax\|\d+\/\d{3}\|\[from\] Recoil/);

    // 3. Hidden opponent movesets NEVER leak into the local player's |request|
    const p1Requests = p1All.split("\n").filter((l) => l.startsWith("|request|")).join("\n");
    const p2Requests = p2All.split("\n").filter((l) => l.startsWith("|request|")).join("\n");
    expect(p1Requests).not.toContain("Flamethrower");
    expect(p2Requests).not.toContain("Moonblast");
  });

  it("guards against stale out-of-order updates and prevents normalized 100/100 from overwriting exact HP", () => {
    let state: CombatantState = { lastRevision: 0, lastEventId: 0 };
    state = applyProtocolLine(state, "|switch|p1a: Garchomp|Garchomp, L50, M|194/194", {
      eventId: 1,
      revision: 1,
    });
    state = applyProtocolLine(state, "|-damage|p1a: Garchomp|149/194", {
      eventId: 2,
      revision: 2,
    });
    expect(state.p1?.currentHp).toBe(149);
    expect(state.p1?.maxHp).toBe(194);

    // Out-of-order older revision (revision 1) MUST be ignored
    const afterStale = applyProtocolLine(
      state,
      "|-damage|p1a: Garchomp|190/194",
      { eventId: 1, revision: 1 },
    );
    expect(afterStale.p1?.currentHp).toBe(149);

    // Stale server snapshot MUST be ignored
    const afterStaleSnap = mergeActiveHpSnapshot(state, {
      revision: 1,
      turn: 1,
      p1: {
        pokemonInstanceId: "p1:garchomp",
        side: "p1",
        name: "Garchomp",
        currentHp: 194,
        maxHp: 194,
        hpPercentage: 100,
        fainted: false,
        status: null,
        exact: true,
      },
      p2: null,
    });
    expect(afterStaleSnap.p1?.currentHp).toBe(149);

    // Normalized 100-denominator condition MUST NOT overwrite exact 194 maxHp
    const parsedNorm = parseHpCondition("77/100 \\/100");
    expect(parsedNorm.isNormalized).toBe(true);
    const afterNorm = applyProtocolLine(
      state,
      "|-damage|p1a: Garchomp|77/100 \\/100",
      { eventId: 3, revision: 3 },
    );
    expect(afterNorm.p1?.maxHp).toBe(194);
    expect(afterNorm.p1?.currentHp).toBe(149);

    // Faint sets exact 0 HP and fainted=true
    const afterFaint = applyProtocolLine(state, "|faint|p1a: Garchomp", {
      eventId: 4,
      revision: 4,
    });
    expect(afterFaint.p1?.currentHp).toBe(0);
    expect(afterFaint.p1?.hpPercentage).toBe(0);
    expect(afterFaint.p1?.fainted).toBe(true);
    expect(afterFaint.p1?.status).toBe("fnt");
  });
});
