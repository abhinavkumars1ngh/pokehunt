import { Dex, TeamValidator } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { ensure } from "./db";

export const ALL_LEARN_METHODS = [
  "level-up",
  "tm",
  "egg",
  "tutor",
  "evolution",
  "form",
  "event",
] as const;

export type LearnMethod = (typeof ALL_LEARN_METHODS)[number];

export const PLAYSTYLES = [
  "balanced",
  "physical",
  "special",
  "mixed",
  "defensive",
  "support",
] as const;

export type Playstyle = (typeof PLAYSTYLES)[number];

export const SUPPORTED_FORMATS = [
  { id: "gen9ou", label: "Gen 9 OU", gen: 9 },
  { id: "gen9uu", label: "Gen 9 UU", gen: 9 },
  { id: "gen9anythinggoes", label: "Gen 9 Anything Goes", gen: 9 },
  { id: "gen9nationaldex", label: "Gen 9 National Dex", gen: 9 },
  { id: "gen8ou", label: "Gen 8 OU", gen: 8 },
  { id: "gen7ou", label: "Gen 7 OU", gen: 7 },
  { id: "gen6ou", label: "Gen 6 OU", gen: 6 },
  { id: "gen5ou", label: "Gen 5 OU", gen: 5 },
  { id: "gen4ou", label: "Gen 4 OU", gen: 4 },
  { id: "gen3ou", label: "Gen 3 OU", gen: 3 },
  { id: "gen2ou", label: "Gen 2 OU", gen: 2 },
  { id: "gen1ou", label: "Gen 1 OU", gen: 1 },
] as const;

export type EventRules = {
  generation: number;
  battleFormat: string;
  levelCap: number;
  minTeam: number;
  maxTeam: number;
  bannedPokemon: string[];
  bannedMoves: string[];
  restrictedAbilities: string[];
  restrictedItems: string[];
  permittedMethods: LearnMethod[];
  movesetCustomizationEnabled: boolean;
  enforceOfficialLearnsets: boolean;
  campusFreeLearnset: boolean;
  customRulesNote: string;
};

export const DEFAULT_EVENT_RULES: EventRules = {
  generation: 9,
  battleFormat: "gen9ou",
  levelCap: 50,
  minTeam: 1,
  maxTeam: 6,
  bannedPokemon: [],
  bannedMoves: [],
  restrictedAbilities: [],
  restrictedItems: [],
  permittedMethods: [...ALL_LEARN_METHODS],
  movesetCustomizationEnabled: true,
  enforceOfficialLearnsets: true,
  campusFreeLearnset: true,
  customRulesNote: "",
};

export function toId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function extractEventRules(
  event?: Partial<Record<keyof EventRules, unknown>> | null,
): EventRules {
  if (!event) return { ...DEFAULT_EVENT_RULES };
  const generation =
    typeof event.generation === "number" &&
    event.generation >= 1 &&
    event.generation <= 9
      ? event.generation
      : DEFAULT_EVENT_RULES.generation;
  const battleFormat =
    typeof event.battleFormat === "string" && event.battleFormat.trim()
      ? toId(event.battleFormat)
      : `gen${generation}ou`;
  const levelCap =
    typeof event.levelCap === "number" &&
    event.levelCap >= 1 &&
    event.levelCap <= 100
      ? event.levelCap
      : DEFAULT_EVENT_RULES.levelCap;
  const minTeam =
    typeof event.minTeam === "number" && event.minTeam >= 1 && event.minTeam <= 6
      ? event.minTeam
      : DEFAULT_EVENT_RULES.minTeam;
  const maxTeam =
    typeof event.maxTeam === "number" &&
    event.maxTeam >= minTeam &&
    event.maxTeam <= 6
      ? event.maxTeam
      : DEFAULT_EVENT_RULES.maxTeam;
  const toIdList = (v: unknown) =>
    Array.isArray(v)
      ? Array.from(new Set(v.map((x) => toId(String(x))).filter(Boolean)))
      : [];
  const rawMethods = Array.isArray(event.permittedMethods)
    ? event.permittedMethods.filter((m): m is LearnMethod =>
        (ALL_LEARN_METHODS as readonly string[]).includes(String(m)),
      )
    : [];

  return {
    generation,
    battleFormat,
    levelCap,
    minTeam,
    maxTeam,
    bannedPokemon: toIdList(event.bannedPokemon),
    bannedMoves: toIdList(event.bannedMoves),
    restrictedAbilities: toIdList(event.restrictedAbilities),
    restrictedItems: toIdList(event.restrictedItems),
    permittedMethods: rawMethods.length
      ? Array.from(new Set(rawMethods))
      : [...ALL_LEARN_METHODS],
    movesetCustomizationEnabled:
      typeof event.movesetCustomizationEnabled === "boolean"
        ? event.movesetCustomizationEnabled
        : DEFAULT_EVENT_RULES.movesetCustomizationEnabled,
    enforceOfficialLearnsets:
      typeof event.enforceOfficialLearnsets === "boolean"
        ? event.enforceOfficialLearnsets
        : DEFAULT_EVENT_RULES.enforceOfficialLearnsets,
    campusFreeLearnset:
      typeof event.campusFreeLearnset === "boolean"
        ? event.campusFreeLearnset
        : DEFAULT_EVENT_RULES.campusFreeLearnset,
    customRulesNote:
      typeof event.customRulesNote === "string" ? event.customRulesNote : "",
  };
}

export type LearnsetMoveEntry = {
  id: string;
  name: string;
  type: string;
  category: "Physical" | "Special" | "Status";
  basePower: number;
  accuracy: number | true;
  pp: number;
  priority: number;
  shortDesc: string;
  desc: string;
  methods: LearnMethod[];
  methodDetails: string[];
  learnLevel: number | null;
  isStab: boolean;
};

type CachedRawLearnset = {
  speciesId: string;
  gen: number;
  isNatDex: boolean;
  entries: Map<
    string,
    {
      methods: Set<LearnMethod>;
      details: Set<string>;
      minLevel: number | null;
    }
  >;
};

const MAX_LEARNSET_CACHE_SIZE = 500;
const learnsetCache = new Map<string, CachedRawLearnset>();
const validatorCache = new Map<string, TeamValidator>();

export function getValidator(formatId: string): TeamValidator {
  const key = toId(formatId) || "gen9ou";
  let v = validatorCache.get(key);
  if (!v) {
    v = new TeamValidator(key);
    validatorCache.set(key, v);
  }
  return v;
}

export function clearLearnsetCache() {
  learnsetCache.clear();
}

export function getLearnsetCacheSize() {
  return learnsetCache.size;
}

function parseSourceCode(
  source: string,
  fromChangesFromOnly: boolean,
): { gen: number; method: LearnMethod; detail: string; level: number | null } | null {
  const match = /^([1-9])([LMETSRVDC])(.*)$/.exec(source);
  if (!match) return null;
  const gen = Number(match[1]);
  const code = match[2];
  const rest = match[3];
  if (fromChangesFromOnly || code === "R") {
    return { gen, method: "form", detail: "Form-exclusive", level: null };
  }
  switch (code) {
    case "L": {
      const lvl = Number(rest);
      if (lvl === 0) {
        return { gen, method: "evolution", detail: "Evolution", level: 0 };
      }
      const validLvl = Number.isFinite(lvl) && lvl > 0 ? lvl : 1;
      return {
        gen,
        method: "level-up",
        detail: `Level ${validLvl}`,
        level: validLvl,
      };
    }
    case "M":
      return { gen, method: "tm", detail: "TM / HM", level: null };
    case "E":
      return { gen, method: "egg", detail: "Egg Move", level: null };
    case "T":
      return { gen, method: "tutor", detail: "Move Tutor", level: null };
    case "S":
      return { gen, method: "event", detail: "Event", level: null };
    case "V":
      return { gen, method: "event", detail: "Virtual Console", level: null };
    case "D":
      return { gen, method: "event", detail: "Special", level: null };
    case "C":
      return { gen, method: "level-up", detail: "Sketch", level: 1 };
    default:
      return null;
  }
}

function computeRawLearnset(
  speciesId: string,
  gen: number,
  isNatDex: boolean,
): CachedRawLearnset {
  const normalizedId = toId(speciesId);
  const cacheKey = `${normalizedId}:${gen}:${isNatDex ? "nd" : "std"}`;
  const existing = learnsetCache.get(cacheKey);
  if (existing) return existing;

  const dex = Dex.forGen(gen);
  const species = dex.species.get(normalizedId);
  const entries: CachedRawLearnset["entries"] = new Map();

  if (species.exists && species.gen <= gen) {
    // Walk lineage: self -> changesFrom (for battle/cosmetic forms like Rotom-Wash) -> prevo chain
    const lineage: { id: string; isFormExclusive: boolean }[] = [
      { id: species.id, isFormExclusive: false },
    ];
    const visited = new Set<string>([species.id]);

    // Handle form inheritance (e.g. Rotom-Wash inherits Rotom's learnset; its own R moves are form-exclusive)
    let cursor = species;
    while (cursor.changesFrom) {
      const base = dex.species.get(
        Array.isArray(cursor.changesFrom)
          ? cursor.changesFrom[0]
          : cursor.changesFrom,
      );
      if (!base.exists || visited.has(base.id)) break;
      visited.add(base.id);
      lineage.push({ id: base.id, isFormExclusive: false });
      cursor = base;
    }

    // Walk pre-evolution chain
    cursor = species;
    while (cursor.prevo) {
      const prevo = dex.species.get(cursor.prevo);
      if (!prevo.exists || visited.has(prevo.id)) break;
      visited.add(prevo.id);
      lineage.push({ id: prevo.id, isFormExclusive: false });
      cursor = prevo;
    }

    // Collect sources respecting generation rules:
    // - In Gen 9 standard (non-NatDex), only Gen 9 sources are legal (HOME resets movesets).
    // - In Gen 1 & Gen 3, no backwards transfer from older gens is possible.
    // - In Gen 2, 4, 5, 6, 7, 8 or NatDex, moves from <= target gen may be legal if the move exists in that gen.
    //   However, we never pull moves from a HIGHER generation than `gen`.
    const strictSingleGen =
      (!isNatDex && gen === 9) || gen === 1 || gen === 3;

    for (const node of lineage) {
      const learnsetData = dex.species.getLearnsetData(node.id);
      const ls = learnsetData?.learnset;
      if (!ls) continue;
      for (const [moveId, sources] of Object.entries(ls)) {
        const move = dex.moves.get(moveId);
        if (!move.exists || move.isNonstandard === "Future") continue;
        if (!isNatDex && move.isNonstandard === "Past") continue;
        if (move.gen > gen) continue;

        for (const src of sources) {
          const parsed = parseSourceCode(src, node.isFormExclusive);
          if (!parsed) continue;
          if (parsed.gen > gen) continue;
          if (strictSingleGen && parsed.gen !== gen) continue;

          let record = entries.get(move.id);
          if (!record) {
            record = {
              methods: new Set<LearnMethod>(),
              details: new Set<string>(),
              minLevel: null,
            };
            entries.set(move.id, record);
          }
          record.methods.add(parsed.method);
          record.details.add(parsed.detail);
          if (
            parsed.level !== null &&
            (record.minLevel === null || parsed.level < record.minLevel)
          ) {
            record.minLevel = parsed.level;
          }
        }
      }
    }
  }

  const result: CachedRawLearnset = {
    speciesId: normalizedId,
    gen,
    isNatDex,
    entries,
  };
  if (learnsetCache.size >= MAX_LEARNSET_CACHE_SIZE) {
    const oldest = learnsetCache.keys().next().value;
    if (oldest !== undefined) learnsetCache.delete(oldest);
  }
  learnsetCache.set(cacheKey, result);
  return result;
}

export function getLegalLearnset(
  speciesId: string,
  rules: EventRules = DEFAULT_EVENT_RULES,
): LearnsetMoveEntry[] {
  const normalizedSpecies = toId(speciesId);
  const isNatDex = rules.battleFormat.includes("nationaldex");
  const gen = rules.generation;
  const dex = Dex.forGen(gen);
  const species = dex.species.get(normalizedSpecies);
  if (!species.exists || species.gen > gen) return [];

  const bannedSet = new Set(rules.bannedMoves);
  const permittedSet = new Set(rules.permittedMethods);
  const results: LearnsetMoveEntry[] = [];

  if (!rules.enforceOfficialLearnsets) {
    // Custom event mode: all non-banned moves that exist in this generation
    for (const move of dex.moves.all()) {
      if (!move.exists || move.gen > gen) continue;
      if (move.isMax || move.isZ) continue;
      if (move.isNonstandard === "Future" || move.isNonstandard === "CAP") continue;
      if (!isNatDex && move.isNonstandard === "Past") continue;
      if (bannedSet.has(move.id)) continue;
      results.push({
        id: move.id,
        name: move.name,
        type: move.type,
        category: move.category,
        basePower: move.basePower,
        accuracy: move.accuracy,
        pp: move.pp,
        priority: move.priority,
        shortDesc: move.shortDesc || move.desc || "",
        desc: move.desc || move.shortDesc || "",
        methods: ["tm"],
        methodDetails: ["Event Open Learnset"],
        learnLevel: null,
        isStab: species.types.includes(move.type),
      });
    }
    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  const raw = computeRawLearnset(normalizedSpecies, gen, isNatDex);
  for (const [moveId, meta] of raw.entries.entries()) {
    if (bannedSet.has(moveId)) continue;
    const allowedMethods = Array.from(meta.methods).filter((m) =>
      permittedSet.has(m),
    );
    if (!allowedMethods.length) continue;

    // If campusFreeLearnset is false, enforce levelCap on level-up-only moves
    if (
      !rules.campusFreeLearnset &&
      allowedMethods.length === 1 &&
      allowedMethods[0] === "level-up" &&
      meta.minLevel !== null &&
      meta.minLevel > rules.levelCap
    ) {
      continue;
    }

    const move = dex.moves.get(moveId);
    if (!move.exists || move.isMax || move.isZ) continue;

    results.push({
      id: move.id,
      name: move.name,
      type: move.type,
      category: move.category,
      basePower: move.basePower,
      accuracy: move.accuracy,
      pp: move.pp,
      priority: move.priority,
      shortDesc: move.shortDesc || move.desc || "",
      desc: move.desc || move.shortDesc || "",
      methods: allowedMethods,
      methodDetails: Array.from(meta.details).sort(),
      learnLevel: meta.minLevel,
      isStab: species.types.includes(move.type),
    });
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

export function precomputeEventLearnsets(
  speciesIds: string[],
  rules: EventRules = DEFAULT_EVENT_RULES,
): number {
  let count = 0;
  for (const id of speciesIds) {
    getLegalLearnset(id, rules);
    count++;
  }
  return count;
}

export function resolveDefaultAbility(
  speciesId: string,
  rules: EventRules = DEFAULT_EVENT_RULES,
  preferredAbility?: string | null,
): string {
  const dex = Dex.forGen(rules.generation);
  const species = dex.species.get(toId(speciesId));
  if (!species.exists) return "";
  if (rules.generation < 3) return "";
  const restricted = new Set([
    ...rules.restrictedAbilities,
    "sandveil",
    "snowcloak",
    "moody",
  ]);
  const available = Object.values(species.abilities).filter(Boolean);
  if (preferredAbility) {
    const match = available.find(
      (a) => toId(a) === toId(preferredAbility),
    );
    if (match && !new Set(rules.restrictedAbilities).has(toId(match))) {
      return match;
    }
  }
  return (
    available.find((a) => !restricted.has(toId(a))) ||
    available[0] ||
    ""
  );
}

const RECOVERY_MOVES = new Set([
  "recover",
  "roost",
  "softboiled",
  "synthesis",
  "moonlight",
  "morningsun",
  "wish",
  "slackoff",
  "shoreup",
  "milkdrink",
  "healorder",
  "strengthsap",
  "rest",
  "drainpunch",
  "gigadrain",
]);

const SETUP_PHYSICAL = new Set([
  "swordsdance",
  "dragondance",
  "bulkup",
  "shellsmash",
  "bellydrum",
  "coil",
  "honeclaws",
  "shiftgear",
  "victorydance",
  "curse",
]);

const SETUP_SPECIAL = new Set([
  "nastyplot",
  "calmmind",
  "quiverdance",
  "tailglow",
  "shellsmash",
  "workup",
  "growth",
]);

const SUPPORT_MOVES = new Set([
  "stealthrock",
  "spikes",
  "toxicspikes",
  "stickyweb",
  "tailwind",
  "lightscreen",
  "reflect",
  "auroraveil",
  "thunderwave",
  "willowisp",
  "toxic",
  "encore",
  "taunt",
  "leechseed",
  "protect",
  "defog",
  "rapidspin",
  "haze",
  "uturn",
  "voltswitch",
  "flipturn",
  "partingshot",
  "wish",
  "healbell",
  "aromatherapy",
  "yawn",
  "spore",
  "sleeppowder",
  "glare",
  "knockoff",
]);

const DEFENSIVE_MOVES = new Set([
  "protect",
  "toxic",
  "willowisp",
  "stealthrock",
  "spikes",
  "thunderwave",
  "leechseed",
  "haze",
  "defog",
  "rapidspin",
  "irondefense",
  "amnesia",
  "cosmicpower",
  "calmmind",
  "bulkup",
  "substitute",
  "bodypress",
  "foulplay",
  "nightshade",
  "seismictoss",
]);

function abilitySynergyBonus(abilityId: string, move: LearnsetMoveEntry): number {
  switch (abilityId) {
    case "technician":
      return move.basePower > 0 && move.basePower <= 60 ? 35 : 0;
    case "adaptability":
      return move.isStab && move.basePower > 0 ? 25 : 0;
    case "sheerforce":
      return move.basePower > 0 && /chance/i.test(move.shortDesc) ? 20 : 0;
    case "ironfist":
      return /punch/i.test(move.name) ? 22 : 0;
    case "strongjaw":
      return /bite|fang|crunch/i.test(move.name) ? 25 : 0;
    case "megalauncher":
      return /pulse|aura/i.test(move.name) ? 25 : 0;
    case "skilllink":
      return /2-5 times/i.test(move.shortDesc) ? 45 : 0;
    case "guts":
      return move.id === "facade" ? 40 : 0;
    case "serenegrace":
      return move.basePower > 0 && /flinch|chance/i.test(move.shortDesc) ? 20 : 0;
    case "drizzle":
      return move.type === "Water" || move.id === "thunder" || move.id === "hurricane"
        ? 22
        : 0;
    case "drought":
      return move.type === "Fire" || move.id === "solarbeam" ? 22 : 0;
    default:
      return 0;
  }
}

export function recommendMoveset(
  speciesId: string,
  playstyle: Playstyle = "balanced",
  rules: EventRules = DEFAULT_EVENT_RULES,
  abilityOverride?: string | null,
): {
  playstyle: Playstyle;
  moves: string[];
  ability: string;
  rationale: string;
} {
  const dex = Dex.forGen(rules.generation);
  const species = dex.species.get(toId(speciesId));
  ensure(species.exists, "Unknown Pokémon.");
  const legal = getLegalLearnset(species.id, rules);
  ensure(legal.length > 0, "No legal moves available under current event rules.");

  const ability = resolveDefaultAbility(species.id, rules, abilityOverride);
  const abilityId = toId(ability);
  const stats = species.baseStats;
  const preferPhysical =
    playstyle === "physical" ||
    (playstyle === "balanced" && stats.atk >= stats.spa + 10);
  const preferSpecial =
    playstyle === "special" ||
    (playstyle === "balanced" && stats.spa > stats.atk + 10);
  const isMixed =
    playstyle === "mixed" ||
    (playstyle === "balanced" && Math.abs(stats.atk - stats.spa) <= 10);

  // Exclude self-KO / charge-turn / unreliable gimmick moves from recommendations unless nothing else exists
  const discouraged = new Set([
    "explosion",
    "selfdestruct",
    "mistyexplosion",
    "hyperbeam",
    "gigaimpact",
    "blastburn",
    "hydrocannon",
    "frenzyplant",
    "splash",
    "celebrate",
    "holdhands",
    "metronome",
    "memento",
    "healingwish",
    "finalgambit",
    "focuspunch",
    "lastresort",
    "dreameater",
    "snore",
    "sleeptalk",
    "belch",
    "synchronoise",
    "futuresight",
    "skydrop",
    "solarbeam",
    "skyattack",
    "fly",
    "dig",
    "dive",
    "bounce",
    "phantomforce",
    "bide",
    "counter",
    "mirrorcoat",
  ]);

  // Filter out moves banned by Showdown format (e.g. OHKO / evasion / baton pass in OU)
  const formatAllowed = legal.filter((m) => {
    if (!rules.enforceOfficialLearnsets) return true;
    const testSet = buildPokemonSet(species.id, [m.name], rules, ability);
    const errors = getValidator(rules.battleFormat).validateSet(testSet, {});
    return !errors || errors.length === 0;
  });

  const pool = formatAllowed.length > 0 ? formatAllowed : legal;

  const scoreMove = (m: LearnsetMoveEntry): number => {
    let score = 0;
    const accFactor = m.accuracy === true ? 1 : m.accuracy / 100;
    const effectivePower = m.basePower * accFactor * (m.isStab ? 1.5 : 1);

    if (discouraged.has(m.id)) score -= 120;
    if (m.accuracy !== true && m.accuracy < 75) score -= 40;
    score += abilitySynergyBonus(abilityId, m);

    if (m.category === "Status") {
      if (playstyle === "defensive") {
        if (RECOVERY_MOVES.has(m.id)) score += 160;
        else if (DEFENSIVE_MOVES.has(m.id)) score += 130;
        else if (SUPPORT_MOVES.has(m.id)) score += 95;
        else score += 10;
      } else if (playstyle === "support") {
        if (SUPPORT_MOVES.has(m.id)) score += 165;
        else if (RECOVERY_MOVES.has(m.id)) score += 135;
        else score += 15;
      } else if (playstyle === "physical") {
        if (SETUP_PHYSICAL.has(m.id)) score += 135;
        else if (RECOVERY_MOVES.has(m.id) && stats.hp + stats.def + stats.spd > 250)
          score += 75;
        else score -= 10;
      } else if (playstyle === "special") {
        if (SETUP_SPECIAL.has(m.id)) score += 135;
        else if (RECOVERY_MOVES.has(m.id) && stats.hp + stats.def + stats.spd > 250)
          score += 75;
        else score -= 10;
      } else if (playstyle === "mixed") {
        if (SETUP_PHYSICAL.has(m.id) || SETUP_SPECIAL.has(m.id)) score += 80;
        else score -= 15;
      } else {
        // balanced
        if (
          (preferPhysical && SETUP_PHYSICAL.has(m.id)) ||
          (preferSpecial && SETUP_SPECIAL.has(m.id))
        ) {
          score += 115;
        } else if (RECOVERY_MOVES.has(m.id) && stats.hp + stats.def + stats.spd >= 240) {
          score += 105;
        } else if (SUPPORT_MOVES.has(m.id)) {
          score += 85;
        } else {
          score -= 10;
        }
      }
      return score;
    }

    // Damaging moves
    score += effectivePower;
    if (m.priority > 0 && m.basePower >= 40) score += 28;
    if (m.isStab) score += 35;

    if (preferPhysical) {
      score += m.category === "Physical" ? 50 : -55;
    } else if (preferSpecial) {
      score += m.category === "Special" ? 50 : -55;
    } else if (isMixed) {
      score += 20;
    } else if (playstyle === "defensive" || playstyle === "support") {
      // Prefer reliable 100% accuracy STAB/utility attacks
      if (m.accuracy === 100 || m.accuracy === true) score += 25;
      if (m.id === "knockoff" || m.id === "scald" || m.id === "bodypress" || m.id === "uturn" || m.id === "voltswitch" || m.id === "flipturn") {
        score += 45;
      }
      if (stats.atk >= stats.spa) {
        score += m.category === "Physical" ? 15 : -10;
      } else {
        score += m.category === "Special" ? 15 : -10;
      }
    }

    return score;
  };

  const ranked = [...pool].sort(
    (a, b) => scoreMove(b) - scoreMove(a) || a.name.localeCompare(b.name),
  );

  const selected: LearnsetMoveEntry[] = [];
  const usedTypes = new Set<string>();
  let statusCount = 0;
  let physCount = 0;
  let specCount = 0;

  const maxStatus =
    playstyle === "support"
      ? 3
      : playstyle === "defensive"
        ? 3
        : playstyle === "balanced"
          ? 1
          : 1;

  const tryPick = (candidate: LearnsetMoveEntry): boolean => {
    if (selected.some((m) => m.id === candidate.id)) return false;
    if (rules.enforceOfficialLearnsets) {
      const testMoves = [...selected.map((m) => m.name), candidate.name];
      const testSet = buildPokemonSet(species.id, testMoves, rules, ability);
      const errors = getValidator(rules.battleFormat).validateSet(testSet, {});
      if (errors && errors.length > 0) return false;
    }
    selected.push(candidate);
    if (candidate.category === "Status") statusCount++;
    else {
      usedTypes.add(candidate.type);
      if (candidate.category === "Physical") physCount++;
      if (candidate.category === "Special") specCount++;
    }
    return true;
  };

  // Pass 1: Guarantee primary STAB attack(s)
  for (const stabType of species.types) {
    const bestStab = ranked.find(
      (m) =>
        m.category !== "Status" &&
        m.type === stabType &&
        m.basePower >= 40 &&
        !discouraged.has(m.id),
    );
    if (bestStab && selected.length < 4) {
      tryPick(bestStab);
    }
  }

  // Pass 2: For mixed attackers, ensure at least one Physical and one Special attack
  if (playstyle === "mixed") {
    if (physCount === 0) {
      const bestPhys = ranked.find(
        (m) => m.category === "Physical" && !discouraged.has(m.id),
      );
      if (bestPhys && selected.length < 4) tryPick(bestPhys);
    }
    if (specCount === 0) {
      const bestSpec = ranked.find(
        (m) => m.category === "Special" && !discouraged.has(m.id),
      );
      if (bestSpec && selected.length < 4) tryPick(bestSpec);
    }
  }

  // Pass 3: Fill remaining slots with diverse coverage and appropriate status/utility
  for (const m of ranked) {
    if (selected.length >= 4) break;
    if (selected.some((x) => x.id === m.id)) continue;
    if (m.category === "Status") {
      if (statusCount >= maxStatus) continue;
      if (scoreMove(m) < 50) continue;
    } else {
      if (usedTypes.has(m.type) && selected.length < 3) continue;
    }
    tryPick(m);
  }

  // Pass 4: Fallback if fewer than 4 moves were picked
  for (const m of ranked) {
    if (selected.length >= 4) break;
    if (selected.some((x) => x.id === m.id)) continue;
    tryPick(m);
  }

  ensure(selected.length >= 1, "No legal moveset could be generated.");

  const playstyleDescriptions: Record<Playstyle, string> = {
    balanced: `Balanced STAB, coverage, and utility tailored to ${species.name}'s base stats.`,
    physical: `Physical attacker focused on ${species.name}'s ${stats.atk} Attack stat.`,
    special: `Special attacker focused on ${species.name}'s ${stats.spa} Sp. Atk stat.`,
    mixed: `Mixed attacker combining Physical (${stats.atk}) and Special (${stats.spa}) threats.`,
    defensive: `Defensive set emphasizing recovery, durability, and reliable STAB.`,
    support: `Support set prioritizing hazards, status, and team utility.`,
  };

  return {
    playstyle,
    moves: selected.map((m) => m.name),
    ability,
    rationale: playstyleDescriptions[playstyle],
  };
}

export function buildPokemonSet(
  speciesId: string,
  moves: string[],
  rules: EventRules = DEFAULT_EVENT_RULES,
  abilityOverride?: string | null,
): PokemonSet {
  const dex = Dex.forGen(rules.generation);
  const species = dex.species.get(toId(speciesId));
  ensure(species.exists, "Unknown Pokémon.");
  const ability = resolveDefaultAbility(species.id, rules, abilityOverride);
  const resolvedMoves = moves.map((m) => {
    const move = dex.moves.get(m);
    return move.exists ? move.name : m;
  });

  const isClassicGen = rules.generation <= 2;
  return {
    name: species.name,
    species: species.name,
    item: "",
    ability,
    moves: resolvedMoves,
    nature: isClassicGen ? "" : "Hardy",
    gender: "",
    evs: isClassicGen
      ? { hp: 252, atk: 252, def: 252, spa: 252, spd: 252, spe: 252 }
      : { hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85 },
    ivs: isClassicGen
      ? { hp: 30, atk: 30, def: 30, spa: 30, spd: 30, spe: 30 }
      : { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: rules.levelCap,
    shiny: false,
  };
}

export function validatePokemonMoveset(
  speciesId: string,
  moves: string[],
  rules: EventRules = DEFAULT_EVENT_RULES,
  abilityOverride?: string | null,
): { normalizedMoves: string[]; set: PokemonSet } {
  const normalizedSpecies = toId(speciesId);
  const dex = Dex.forGen(rules.generation);
  const species = dex.species.get(normalizedSpecies);
  ensure(
    species.exists && species.gen <= rules.generation,
    `${speciesId} is not available in Generation ${rules.generation}.`,
  );
  ensure(
    !rules.bannedPokemon.includes(species.id),
    `${species.name} is banned under the current event rules.`,
  );

  ensure(Array.isArray(moves), "Moveset must be a list of moves.");
  ensure(
    moves.length >= 1,
    "Each Pokémon must have at least one legal move before battling.",
  );
  ensure(
    moves.length <= 4,
    "A Pokémon cannot have more than four moves.",
  );

  const normalizedMoveIds: string[] = [];
  const normalizedMoves: string[] = [];
  const seen = new Set<string>();
  const bannedMoveSet = new Set(rules.bannedMoves);

  for (const rawMove of moves) {
    ensure(
      typeof rawMove === "string" && rawMove.trim().length > 0,
      "Every move slot must be a valid move name.",
    );
    const move = dex.moves.get(rawMove);
    ensure(
      move.exists && move.gen <= rules.generation,
      `"${rawMove}" is not a valid move in Generation ${rules.generation}.`,
    );
    ensure(
      !seen.has(move.id),
      `Duplicate move "${move.name}" is not allowed.`,
    );
    ensure(
      !bannedMoveSet.has(move.id),
      `"${move.name}" is banned under the current event rules.`,
    );
    seen.add(move.id);
    normalizedMoveIds.push(move.id);
    normalizedMoves.push(move.name);
  }

  if (rules.enforceOfficialLearnsets) {
    const legalMoves = getLegalLearnset(species.id, rules);
    const legalMap = new Map(legalMoves.map((m) => [m.id, m]));
    for (let i = 0; i < normalizedMoveIds.length; i++) {
      const mId = normalizedMoveIds[i];
      ensure(
        legalMap.has(mId),
        `${species.name} cannot legally learn "${normalizedMoves[i]}" under the current Generation ${rules.generation} ruleset.`,
      );
    }
  }

  if (abilityOverride) {
    const abilId = toId(abilityOverride);
    ensure(
      !rules.restrictedAbilities.includes(abilId),
      `Ability "${abilityOverride}" is restricted under the current event rules.`,
    );
    const speciesAbilities = Object.values(species.abilities).map(toId);
    ensure(
      speciesAbilities.includes(abilId),
      `${species.name} cannot have the ability "${abilityOverride}".`,
    );
  }

  const set = buildPokemonSet(species.id, normalizedMoves, rules, abilityOverride);

  if (rules.enforceOfficialLearnsets) {
    const validator = getValidator(rules.battleFormat);
    const rawErrors = validator.validateSet(structuredClone(set), {});
    // Ignore Showdown's non-legality sanity hints when admin intentionally sets a custom levelCap < 100
    const errors = rawErrors?.filter((e) => !e.includes("(If this was intentional"));
    ensure(
      !errors || errors.length === 0,
      errors?.join(" ") || "Moveset is not legal under the selected battle format.",
    );
  }

  return { normalizedMoves, set };
}

export function validateTeamWithRules(
  sets: PokemonSet[],
  rules: EventRules = DEFAULT_EVENT_RULES,
): void {
  ensure(
    sets.length >= rules.minTeam && sets.length <= rules.maxTeam,
    `Choose ${rules.minTeam}–${rules.maxTeam} Pokémon.`,
  );

  for (const set of sets) {
    const speciesId = toId(set.species);
    ensure(
      !rules.bannedPokemon.includes(speciesId),
      `${set.species} is banned under the current event rules.`,
    );
    if (set.ability) {
      ensure(
        !rules.restrictedAbilities.includes(toId(set.ability)),
        `Ability "${set.ability}" is restricted under the current event rules.`,
      );
    }
    if (set.item) {
      ensure(
        !rules.restrictedItems.includes(toId(set.item)),
        `Item "${set.item}" is restricted under the current event rules.`,
      );
    }
    ensure(
      set.level <= rules.levelCap,
      `${set.species} exceeds the level cap (${rules.levelCap}).`,
    );
    validatePokemonMoveset(speciesId, set.moves, rules, set.ability || null);
  }

  if (rules.enforceOfficialLearnsets) {
    const errors = getValidator(rules.battleFormat).validateTeam(
      structuredClone(sets),
    );
    const legalityErrors = errors?.filter(e => !(rules.levelCap < 100 && e.includes("is level") && e.includes("(If this was intentional")));
    ensure(!legalityErrors?.length, legalityErrors?.join(" ") ?? "Invalid team.");
  }
}

const ALL_TYPES = [
  "Normal",
  "Fire",
  "Water",
  "Electric",
  "Grass",
  "Ice",
  "Fighting",
  "Poison",
  "Ground",
  "Flying",
  "Psychic",
  "Bug",
  "Rock",
  "Ghost",
  "Dragon",
  "Dark",
  "Steel",
  "Fairy",
] as const;

export type MatchupSummary = {
  speciesId: string;
  speciesName: string;
  types: string[];
  weaknesses: { type: string; multiplier: number }[];
  resistances: { type: string; multiplier: number }[];
  immunities: string[];
};

export function analyzePokemonMatchup(
  speciesId: string,
  gen = 9,
): MatchupSummary {
  const dex = Dex.forGen(gen);
  const species = dex.species.get(toId(speciesId));
  if (!species.exists) {
    return {
      speciesId,
      speciesName: speciesId,
      types: [],
      weaknesses: [],
      resistances: [],
      immunities: [],
    };
  }
  const weaknesses: { type: string; multiplier: number }[] = [];
  const resistances: { type: string; multiplier: number }[] = [];
  const immunities: string[] = [];

  for (const atkType of ALL_TYPES) {
    if (gen < 6 && atkType === "Fairy") continue;
    if (gen < 2 && (atkType === "Dark" || atkType === "Steel")) continue;
    let mult = 1;
    let immune = false;
    for (const defType of species.types) {
      const typeData = dex.types.get(defType);
      const taken = typeData.damageTaken[atkType];
      if (taken === 3) {
        immune = true;
        break;
      } else if (taken === 1) {
        mult *= 2;
      } else if (taken === 2) {
        mult *= 0.5;
      }
    }
    if (immune) immunities.push(atkType);
    else if (mult > 1) weaknesses.push({ type: atkType, multiplier: mult });
    else if (mult < 1) resistances.push({ type: atkType, multiplier: mult });
  }

  return {
    speciesId: species.id,
    speciesName: species.name,
    types: [...species.types],
    weaknesses,
    resistances,
    immunities,
  };
}
