"use client";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

export type LearnMethod =
  | "level-up"
  | "tm"
  | "egg"
  | "tutor"
  | "evolution"
  | "form"
  | "event";

export type Playstyle =
  | "balanced"
  | "physical"
  | "special"
  | "mixed"
  | "defensive"
  | "support";

export type LearnsetMove = {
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

export type MatchupSummary = {
  speciesId: string;
  speciesName: string;
  types: string[];
  weaknesses: { type: string; multiplier: number }[];
  resistances: { type: string; multiplier: number }[];
  immunities: string[];
};

export type EventRulesSummary = {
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

const PLAYSTYLE_LABELS: Record<Playstyle, string> = {
  balanced: "Balanced",
  physical: "Physical attacker",
  special: "Special attacker",
  mixed: "Mixed attacker",
  defensive: "Defensive",
  support: "Support",
};

const METHOD_LABELS: Record<LearnMethod, string> = {
  "level-up": "Level-up",
  tm: "TM / HM",
  egg: "Egg",
  tutor: "Tutor",
  evolution: "Evolution",
  form: "Form",
  event: "Event",
};

async function fetchJson<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: method === "GET" ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Unable to complete request.");
  return data;
}

type Props = {
  mode: "trainer" | "gym-leader";
  captureId?: string;
  speciesId: string;
  speciesName: string;
  initialMoves?: string[];
  initialAbility?: string | null;
  expectedVersion?: number;
  customSaveEndpoint?: string;
  titleOverride?: string;
  onSaved: () => Promise<void> | void;
  onClose: () => void;
};

export function MovesetEditor({
  mode,
  captureId,
  speciesId,
  speciesName,
  initialMoves,
  initialAbility,
  expectedVersion,
  customSaveEndpoint,
  titleOverride,
  onSaved,
  onClose,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [learnset, setLearnset] = useState<LearnsetMove[]>([]);
  const [matchup, setMatchup] = useState<MatchupSummary | null>(null);
  const [rules, setRules] = useState<EventRulesSummary | null>(null);
  const [abilities, setAbilities] = useState<string[]>([]);
  const [ability, setAbility] = useState<string>(initialAbility || "");
  const [moves, setMoves] = useState<string[]>(initialMoves || []);
  const [version, setVersion] = useState<number | undefined>(expectedVersion);
  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const [inspected, setInspected] = useState<LearnsetMove | null>(null);

  // Filters
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [methodFilter, setMethodFilter] = useState("");

  // Recommendations
  const [playstyle, setPlaystyle] = useState<Playstyle>("balanced");
  const [rationale, setRationale] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const load = async () => {
      try {
        if (mode === "trainer" && captureId) {
          const d = await fetchJson<{
            currentMoves: string[];
            ability: string;
            movesetVersion: number;
            learnset: LearnsetMove[];
            matchup: MatchupSummary;
            rules: EventRulesSummary;
            capture: { species: { abilities: string[] } };
          }>(`captures/${captureId}/moveset`);
          if (!active) return;
          setMoves(d.currentMoves);
          setAbility(d.ability || "");
          setVersion(d.movesetVersion);
          setLearnset(d.learnset);
          setMatchup(d.matchup);
          setRules(d.rules);
          setAbilities(d.capture.species.abilities || []);
        } else {
          const d = await fetchJson<{
            species: { abilities: string[] };
            moves: LearnsetMove[];
            matchup: MatchupSummary;
            rules: EventRulesSummary;
          }>(`learnsets/${speciesId}`);
          if (!active) return;
          setLearnset(d.moves);
          setMatchup(d.matchup);
          setRules(d.rules);
          setAbilities(d.species.abilities || []);
          if (initialMoves && initialMoves.length) setMoves(initialMoves);
          if (initialAbility) setAbility(initialAbility);
        }
      } catch (e) {
        if (active) setError((e as Error).message);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [mode, captureId, speciesId, initialMoves, initialAbility]);

  const moveByName = useMemo(() => {
    const map = new Map<string, LearnsetMove>();
    for (const m of learnset) {
      map.set(m.name.toLowerCase(), m);
      map.set(m.id, m);
    }
    return map;
  }, [learnset]);

  const availableTypes = useMemo(
    () => Array.from(new Set(learnset.map((m) => m.type))).sort(),
    [learnset],
  );

  const filteredMoves = useMemo(() => {
    const q = query.trim().toLowerCase();
    return learnset.filter((m) => {
      if (q && !m.name.toLowerCase().includes(q) && !m.shortDesc.toLowerCase().includes(q)) {
        return false;
      }
      if (typeFilter && m.type !== typeFilter) return false;
      if (categoryFilter && m.category !== categoryFilter) return false;
      if (methodFilter && !m.methods.includes(methodFilter as LearnMethod)) return false;
      return true;
    });
  }, [learnset, query, typeFilter, categoryFilter, methodFilter]);

  const selectedIds = useMemo(
    () => new Set(moves.map((m) => m.toLowerCase().replace(/[^a-z0-9]/g, ""))),
    [moves],
  );

  const customizationDisabled = rules ? !rules.movesetCustomizationEnabled : false;

  function assignMove(move: LearnsetMove) {
    if (customizationDisabled) return;
    setError("");
    setStatus("");
    if (selectedIds.has(move.id)) {
      setError(`"${move.name}" is already in this moveset.`);
      return;
    }
    if (activeSlot !== null && activeSlot < moves.length) {
      const next = [...moves];
      next[activeSlot] = move.name;
      setMoves(next);
      setActiveSlot(null);
      return;
    }
    if (moves.length >= 4) {
      setError("Moveset is full (4 moves max). Select a slot to replace or remove a move first.");
      return;
    }
    setMoves([...moves, move.name]);
  }

  function removeMove(index: number) {
    if (customizationDisabled) return;
    setMoves(moves.filter((_, i) => i !== index));
    if (activeSlot === index) setActiveSlot(null);
  }

  function reorderMove(index: number, delta: -1 | 1) {
    if (customizationDisabled) return;
    const target = index + delta;
    if (target < 0 || target >= moves.length) return;
    const next = [...moves];
    [next[index], next[target]] = [next[target], next[index]];
    setMoves(next);
    if (activeSlot === index) setActiveSlot(target);
  }

  async function applyRecommendation(saveImmediately: boolean) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (saveImmediately) {
        const endpoint =
          mode === "trainer" && captureId
            ? `captures/${captureId}/moveset/reset`
            : `gym-leader/pokemon/${speciesId}/moveset/reset`;
        const res = await fetchJson<{
          recommendation: { moves: string[]; ability: string; rationale: string };
          capture?: { movesetVersion: number };
          gym?: { teamVersion: number };
        }>(endpoint, "POST", { playstyle });
        setMoves(res.recommendation.moves);
        setAbility(res.recommendation.ability || "");
        setRationale(res.recommendation.rationale);
        if (res.capture?.movesetVersion !== undefined) setVersion(res.capture.movesetVersion);
        if (res.gym?.teamVersion !== undefined) setVersion(res.gym.teamVersion);
        setStatus("Reset to recommended moveset and saved.");
        await onSaved();
      } else {
        const res = await fetchJson<{
          moves: string[];
          ability: string;
          rationale: string;
        }>(`learnsets/${speciesId}/recommend`, "POST", {
          playstyle,
          ability: ability || null,
        });
        setMoves(res.moves);
        if (res.ability) setAbility(res.ability);
        setRationale(res.rationale);
        setStatus("Previewing recommended moveset. Click Save moveset to persist.");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveMoveset() {
    if (moves.length < 1 || moves.length > 4) {
      setError("Choose between 1 and 4 distinct legal moves.");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const endpoint =
        customSaveEndpoint ||
        (mode === "trainer" && captureId
          ? `captures/${captureId}/moveset`
          : `gym-leader/pokemon/${speciesId}/moveset`);
      const payload: Record<string, unknown> = {
        moves,
        ability: ability || null,
      };
      if (version !== undefined) payload.expectedVersion = version;
      const res = await fetchJson<{
        capture?: { movesetVersion: number };
        gym?: { teamVersion: number };
        teamVersion?: number;
      }>(endpoint, "PATCH", payload);
      if (res.capture?.movesetVersion !== undefined) setVersion(res.capture.movesetVersion);
      if (res.gym?.teamVersion !== undefined) setVersion(res.gym.teamVersion);
      if (res.teamVersion !== undefined) setVersion(res.teamVersion);
      setStatus("Moveset validated and saved.");
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel moveset-editor" aria-label={`Moveset editor for ${speciesName}`}>
      <div className="section-head">
        <div>
          <span className="eyebrow">
            {titleOverride ||
              (mode === "gym-leader"
                ? "GYM LEADER MOVESET EDITOR"
                : "POKÉMON MOVESET EDITOR")}
          </span>
          <h2>{speciesName}</h2>
          {rules && (
            <p className="fine">
              Gen {rules.generation} · {rules.battleFormat.toUpperCase()} · Level {rules.levelCap} cap
              {rules.campusFreeLearnset ? " · Campus open learnset rule active" : ""}
              {!rules.enforceOfficialLearnsets ? " · Custom unrestricted movesets" : ""}
            </p>
          )}
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close moveset editor">
          <X size={20} />
        </button>
      </div>

      {customizationDisabled && (
        <p className="notice" role="status">
          Moveset customization is currently disabled by the event organizer. You can inspect legal moves below.
        </p>
      )}

      {loading ? (
        <p role="status">Loading legal learnset…</p>
      ) : (
        <>
          {matchup && (
            <div className="matchup-strip">
              <div className="actions">
                {matchup.types.map((t) => (
                  <span className="type" key={t}>
                    {t}
                  </span>
                ))}
                {abilities.length > 0 && (
                  <label className="inline">
                    Ability:
                    <select
                      aria-label="Select ability"
                      value={ability}
                      disabled={customizationDisabled}
                      onChange={(e) => setAbility(e.target.value)}
                    >
                      {abilities.map((a) => {
                        const restricted = rules?.restrictedAbilities.includes(
                          a.toLowerCase().replace(/[^a-z0-9]/g, ""),
                        );
                        return (
                          <option key={a} value={a} disabled={restricted}>
                            {a}
                            {restricted ? " (Restricted)" : ""}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                )}
              </div>
              <div className="matchup-badges">
                {matchup.weaknesses.length > 0 && (
                  <span className="fine">
                    <strong>Weak to:</strong>{" "}
                    {matchup.weaknesses
                      .map((w) => `${w.type}${w.multiplier === 4 ? " (4×)" : ""}`)
                      .join(", ")}
                  </span>
                )}
                {matchup.resistances.length > 0 && (
                  <span className="fine">
                    <strong>Resists:</strong>{" "}
                    {matchup.resistances.map((r) => r.type).join(", ")}
                  </span>
                )}
                {matchup.immunities.length > 0 && (
                  <span className="fine">
                    <strong>Immune:</strong> {matchup.immunities.join(", ")}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="moveset-slots-section">
            <div className="section-head">
              <h3>Current moveset ({moves.length}/4)</h3>
              <div className="actions">
                <select
                  aria-label="Recommended playstyle"
                  value={playstyle}
                  onChange={(e) => setPlaystyle(e.target.value as Playstyle)}
                  disabled={customizationDisabled || busy}
                >
                  {(Object.keys(PLAYSTYLE_LABELS) as Playstyle[]).map((p) => (
                    <option key={p} value={p}>
                      {PLAYSTYLE_LABELS[p]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary"
                  disabled={customizationDisabled || busy}
                  onClick={() => void applyRecommendation(false)}
                >
                  <Sparkles size={15} /> Recommend
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={customizationDisabled || busy}
                  onClick={() => void applyRecommendation(true)}
                >
                  <RotateCcw size={15} /> Reset to recommended
                </button>
              </div>
            </div>
            {rationale && <p className="fine">{rationale}</p>}

            <div className="moveset-slots">
              {Array.from({ length: 4 }, (_, i) => {
                const moveName = moves[i];
                const meta = moveName
                  ? moveByName.get(moveName.toLowerCase()) ||
                    moveByName.get(moveName.toLowerCase().replace(/[^a-z0-9]/g, ""))
                  : undefined;
                const isSelected = activeSlot === i;
                return (
                  <div
                    key={i}
                    className={`move-slot ${moveName ? "filled" : ""} ${isSelected ? "selected" : ""}`}
                  >
                    {moveName ? (
                      <>
                        <div className="move-slot-head">
                          <button
                            type="button"
                            className="quiet move-slot-select"
                            onClick={() => {
                              setActiveSlot(isSelected ? null : i);
                              if (meta) setInspected(meta);
                            }}
                          >
                            <strong>{moveName}</strong>
                            {meta && (
                              <span className="fine">
                                {meta.type} · {meta.category}
                                {meta.isStab ? " · STAB" : ""}
                              </span>
                            )}
                          </button>
                          <div className="move-slot-controls">
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Move ${moveName} up`}
                              disabled={i === 0 || customizationDisabled}
                              onClick={() => reorderMove(i, -1)}
                            >
                              <ArrowUp size={15} />
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Move ${moveName} down`}
                              disabled={i === moves.length - 1 || customizationDisabled}
                              onClick={() => reorderMove(i, 1)}
                            >
                              <ArrowDown size={15} />
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Remove ${moveName}`}
                              disabled={customizationDisabled}
                              onClick={() => removeMove(i)}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>
                        {meta && (
                          <div className="fine">
                            Pwr {meta.basePower || "—"} · Acc{" "}
                            {meta.accuracy === true ? "—" : `${meta.accuracy}%`} · PP {meta.pp}
                            {meta.priority !== 0 ? ` · Pri ${meta.priority > 0 ? "+" : ""}${meta.priority}` : ""}
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="fine">Empty slot {i + 1} — pick a move below</span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="actions">
              <button
                type="button"
                disabled={customizationDisabled || busy || moves.length < 1}
                onClick={() => void saveMoveset()}
              >
                <Save size={16} /> {busy ? "Validating…" : "Save moveset"}
              </button>
              <button type="button" className="secondary" onClick={onClose}>
                Done
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {status && <p role="status">{status}</p>}
          </div>

          {inspected && (
            <div className="move-inspector">
              <div className="section-head">
                <strong>
                  {inspected.name} ({inspected.type} · {inspected.category})
                </strong>
                <span className="fine">
                  Learned via: {inspected.methodDetails.join(", ")}
                </span>
              </div>
              <p className="fine">
                Power: {inspected.basePower || "—"} · Accuracy:{" "}
                {inspected.accuracy === true ? "Always hits" : `${inspected.accuracy}%`} · PP:{" "}
                {inspected.pp} · Priority: {inspected.priority}
              </p>
              <p>{inspected.desc || inspected.shortDesc}</p>
            </div>
          )}

          <div className="learnset-browser">
            <h3>Legal learnset ({filteredMoves.length} moves)</h3>
            <div className="filters">
              <label className="search-input">
                <Search size={15} />
                <input
                  aria-label="Search legal moves"
                  placeholder="Search moves by name…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <select
                aria-label="Filter moves by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
              >
                <option value="">All types</option>
                {availableTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter moves by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="">All categories</option>
                <option value="Physical">Physical</option>
                <option value="Special">Special</option>
                <option value="Status">Status</option>
              </select>
              <select
                aria-label="Filter moves by learn method"
                value={methodFilter}
                onChange={(e) => setMethodFilter(e.target.value)}
              >
                <option value="">All learn methods</option>
                {(Object.keys(METHOD_LABELS) as LearnMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>

            <div className="learnset-list">
              {filteredMoves.map((m) => {
                const alreadyAdded = selectedIds.has(m.id);
                return (
                  <div
                    key={m.id}
                    className={`learnset-row ${alreadyAdded ? "chosen" : ""}`}
                    onClick={() => setInspected(m)}
                  >
                    <div className="learnset-row-main">
                      <strong>
                        {m.name} {m.isStab && <span className="pill">STAB</span>}
                      </strong>
                      <span className="fine">
                        {m.type} · {m.category} · Pwr {m.basePower || "—"} · Acc{" "}
                        {m.accuracy === true ? "—" : `${m.accuracy}%`} · PP {m.pp}
                        {m.priority !== 0
                          ? ` · Pri ${m.priority > 0 ? "+" : ""}${m.priority}`
                          : ""}
                      </span>
                      <span className="fine">
                        {m.methodDetails.join(" · ")} — {m.shortDesc}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      disabled={customizationDisabled || alreadyAdded}
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspected(m);
                        assignMove(m);
                      }}
                    >
                      {alreadyAdded
                        ? "Added"
                        : activeSlot !== null
                          ? `Replace #${activeSlot + 1}`
                          : "Add"}
                    </button>
                  </div>
                );
              })}
              {!filteredMoves.length && (
                <p className="fine">No legal moves match your search or filters.</p>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
