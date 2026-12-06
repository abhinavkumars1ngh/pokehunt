export type SideKey = "p1" | "p2";

export type CanonicalPokemonHp = {
  pokemonInstanceId: string;
  side: SideKey;
  name: string;
  currentHp: number;
  maxHp: number;
  hpPercentage: number;
  fainted: boolean;
  status: string | null;
  exact: boolean;
};

export type ActiveHpSnapshot = {
  revision: number;
  turn: number;
  p1: CanonicalPokemonHp | null;
  p2: CanonicalPokemonHp | null;
};

export type ParsedCondition = {
  currentHp: number;
  maxHp: number | null;
  fainted: boolean;
  status: string | null;
  isNormalized: boolean;
};

/**
 * Append Pokémon Showdown's built-in `Exact HP Mod` rule to a format ID so both
 * player streams report exact current/max HP without affecting legality or mechanics.
 */
export function withExactHpMod(formatId: string): string {
  const trimmed = (formatId || "gen9ou").trim();
  if (/exact\s*hp\s*mod/i.test(trimmed)) return trimmed;
  return trimmed.includes("@@@")
    ? `${trimmed}, Exact HP Mod`
    : `${trimmed}@@@Exact HP Mod`;
}

/**
 * Parse a Pokémon Showdown HP/condition string (e.g. "149/194", "6/162 par",
 * "100/100", "0 fnt", "0/194 fnt") while distinguishing exact fractions from
 * normalized 100-denominator public percentages.
 */
export function parseHpCondition(raw: string): ParsedCondition {
  const cleaned = (raw || "").trim();
  if (!cleaned) {
    return {
      currentHp: 0,
      maxHp: null,
      fainted: false,
      status: null,
      isNormalized: false,
    };
  }
  const parts = cleaned.split(/\s+/);
  const hpPart = parts[0] || "";
  const statusPart = parts[1] || null;

  if (hpPart === "0" || statusPart === "fnt" || hpPart.startsWith("0/")) {
    const denom = hpPart.includes("/") ? Number(hpPart.split("/")[1]) : null;
    return {
      currentHp: 0,
      maxHp: denom && Number.isFinite(denom) && denom > 0 ? denom : null,
      fainted: true,
      status: "fnt",
      isNormalized: false,
    };
  }

  if (hpPart.includes("/")) {
    const [curStr, maxStr] = hpPart.split("/");
    const currentHp = Math.max(0, Number(curStr) || 0);
    const maxHp = Math.max(1, Number(maxStr) || 100);
    const isNormalized = maxHp === 100 && parts.some((p) => p === "\\/100");
    return {
      currentHp,
      maxHp,
      fainted: currentHp <= 0,
      status: statusPart,
      isNormalized,
    };
  }

  return {
    currentHp: Math.max(0, Number(hpPart) || 0),
    maxHp: null,
    fainted: false,
    status: statusPart,
    isNormalized: false,
  };
}

export function computeHpPercentage(currentHp: number, maxHp: number): number {
  if (maxHp <= 0) return 0;
  const pct = (Math.max(0, currentHp) / maxHp) * 100;
  return Math.min(100, Math.max(0, Math.round(pct * 10000) / 10000));
}

export type CombatantState = {
  p1?: CanonicalPokemonHp;
  p2?: CanonicalPokemonHp;
  lastRevision: number;
  lastEventId: number;
};

/**
 * Safely apply a single Pokémon Showdown protocol line to client combatant state,
 * preserving exact HP values and guarding against out-of-order/stale updates.
 */
export function applyProtocolLine(
  prev: CombatantState,
  line: string,
  meta?: { eventId?: number; revision?: number },
): CombatantState {
  if (
    meta?.revision !== undefined &&
    meta.revision < prev.lastRevision
  ) {
    return prev;
  }
  const p = line.split("|");
  const tag = p[1];
  if (!tag) return prev;

  const sideRaw = p[2]?.slice(0, 2);
  if (sideRaw !== "p1" && sideRaw !== "p2") return prev;
  const side: SideKey = sideRaw;

  const nextRevision =
    meta?.revision !== undefined
      ? Math.max(prev.lastRevision, meta.revision)
      : prev.lastRevision;
  const nextEventId =
    meta?.eventId !== undefined
      ? Math.max(prev.lastEventId, meta.eventId)
      : prev.lastEventId;

  if (tag === "switch" || tag === "drag" || tag === "replace") {
    const name = (p[3] || "").split(",")[0].trim();
    const parsed = parseHpCondition(p[4] || "");
    const existing = prev[side];
    const maxHp =
      parsed.maxHp ??
      (existing && existing.name === name ? existing.maxHp : 100);
    const currentHp = parsed.fainted ? 0 : Math.min(parsed.currentHp, maxHp);
    const updated: CanonicalPokemonHp = {
      pokemonInstanceId: `${side}:${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      side,
      name,
      currentHp,
      maxHp,
      hpPercentage: computeHpPercentage(currentHp, maxHp),
      fainted: parsed.fainted || currentHp <= 0,
      status: parsed.status,
      exact: !parsed.isNormalized,
    };
    return {
      ...prev,
      [side]: updated,
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  if (tag === "-damage" || tag === "-heal" || tag === "-sethp") {
    const existing = prev[side];
    if (!existing) return prev;
    const parsed = parseHpCondition(p[3] || "");
    // Never let a normalized 100-denominator value overwrite an already-known exact maxHp
    if (parsed.isNormalized && existing.exact && existing.maxHp !== 100) {
      return prev;
    }
    const maxHp = parsed.maxHp ?? existing.maxHp;
    const currentHp = parsed.fainted ? 0 : Math.min(parsed.currentHp, maxHp);
    const updated: CanonicalPokemonHp = {
      ...existing,
      currentHp,
      maxHp,
      hpPercentage: computeHpPercentage(currentHp, maxHp),
      fainted: parsed.fainted || currentHp <= 0,
      status: parsed.status ?? (parsed.fainted ? "fnt" : existing.status),
      exact: existing.exact || !parsed.isNormalized,
    };
    return {
      ...prev,
      [side]: updated,
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  if (tag === "faint") {
    const existing = prev[side];
    if (!existing) return prev;
    return {
      ...prev,
      [side]: {
        ...existing,
        currentHp: 0,
        hpPercentage: 0,
        fainted: true,
        status: "fnt",
      },
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  if (tag === "-status") {
    const existing = prev[side];
    if (!existing) return prev;
    return {
      ...prev,
      [side]: { ...existing, status: p[3] || existing.status },
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  if (tag === "-curestatus") {
    const existing = prev[side];
    if (!existing) return prev;
    return {
      ...prev,
      [side]: { ...existing, status: null },
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  if (tag === "detailschange" || tag === "-formechange") {
    const existing = prev[side];
    if (!existing) return prev;
    const newName = (p[3] || "").split(",")[0].trim();
    if (!newName) return prev;
    return {
      ...prev,
      [side]: { ...existing, name: newName },
      lastRevision: nextRevision,
      lastEventId: nextEventId,
    };
  }

  return prev;
}

/**
 * Merge an authoritative server-projected ActiveHpSnapshot into client state,
 * ignoring stale snapshots from older revisions.
 */
export function mergeActiveHpSnapshot(
  prev: CombatantState,
  snapshot: ActiveHpSnapshot | null | undefined,
): CombatantState {
  if (!snapshot || snapshot.revision < prev.lastRevision) return prev;
  return {
    p1: snapshot.p1 ?? prev.p1,
    p2: snapshot.p2 ?? prev.p2,
    lastRevision: Math.max(prev.lastRevision, snapshot.revision),
    lastEventId: prev.lastEventId,
  };
}
