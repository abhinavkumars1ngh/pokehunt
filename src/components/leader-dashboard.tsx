"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Check, Plus, Shield, Swords } from "lucide-react";
import eventSpecies from "../lib/event-species.json";
import {
  MovesetEditor,
  type EventRulesSummary,
  type MatchupSummary,
} from "./moveset-editor";
import { OfficialBadgeIcon, type OfficialBadgeItem } from "./official-badge";

type Difficulty = "EASY" | "MEDIUM" | "HARD";
const DIFFICULTIES: Difficulty[] = ["EASY", "MEDIUM", "HARD"];
const DIFFICULTY_META: Record<
  Difficulty,
  { label: string; hint: string }
> = {
  EASY: {
    label: "Easy",
    hint: "Accessible Pokémon and straightforward offensive movesets for casual challengers.",
  },
  MEDIUM: {
    label: "Medium",
    hint: "Balanced compositions with strong STAB, coverage, and useful status moves.",
  },
  HARD: {
    label: "Hard",
    hint: "Optimized competitive movesets, setup threats, defensive cores, and synergy.",
  },
};

type OwnedCapture = {
  id: string;
  speciesId: string;
  source: "QR_CAPTURE" | "ADMIN_ALLOCATION";
  moves: string[];
  effectiveMoves: string[];
  ability: string | null;
  movesetVersion: number;
  gymCategory: string;
  species: {
    id: string;
    num: number;
    name: string;
    types: string[];
    gen: number;
    abilities: string[];
  };
  matchup: MatchupSummary;
};

type DifficultyTeamMember = {
  captureId: string;
  position: number;
  speciesId: string;
  speciesName: string;
  types: string[];
  moves: string[];
  ability: string | null;
  matchup: MatchupSummary;
};

type DifficultyTeamSummary = {
  id: string;
  difficulty: Difficulty;
  version: number;
  valid: boolean;
  validationError: string | null;
  members: DifficultyTeamMember[];
  sharedWeaknesses: { type: string; count: number }[];
};

type DashboardData = {
  auth?: {
    authorized: boolean;
    reason?: string;
    userRole: string;
    establishmentId: string | null;
    establishmentName: string | null;
    category: "OFFICIAL_GYM" | "TEAM_ROCKET" | "LEGACY" | null;
    officialCode: string | null;
    leaderPosition: 1 | 2 | null;
    isSubstitute: boolean;
    substitutionStatus: string;
  };
  entryCode: string;
  gym: {
    id: string;
    category?: "OFFICIAL_GYM" | "TEAM_ROCKET" | "LEGACY";
    officialCode?: string | null;
    badgeMeta?: OfficialBadgeItem | null;
    positionAvailable?: boolean;
    name: string;
    type: string;
    description: string;
    available: boolean;
    badgeName: string;
    reward: number;
    defaultDifficulty: Difficulty;
    roster: string[];
  } | null;
  rules?: EventRulesSummary;
  gymAllocations?: {
    id: string;
    speciesId: string;
    gymCategory: string;
    species: { id: string; num: number; name: string; types: string[] };
  }[];
  officialTeams?: Record<
    Difficulty,
    {
      id: string;
      difficulty: Difficulty;
      label: string;
      version: number;
      count: number;
      requiredCount: number;
      status: string;
      statusLabel: string;
      ready: boolean;
      validationError: string | null;
      slots: {
        allocationId: string;
        position: number;
        speciesId: string;
        speciesName: string;
        types: string[];
        moves: string[];
        ability: string | null;
      }[];
    }
  > | null;
  collection: OwnedCapture[];
  difficultyTeams: Record<Difficulty, DifficultyTeamSummary> | null;
  challenges: {
    id: string;
    trainerId: string;
    status: string;
    battle?: { id: string; status: string; difficulty?: Difficulty | null };
  }[];
  battleHistory: {
    id: string;
    status: string;
    winnerId: string | null;
    difficulty: Difficulty | null;
    trainerId: string;
    createdAt: string;
  }[];
};

async function api<T = unknown>(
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

export function LeaderDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [message, setMessage] = useState("");
  const [activeTab, setActiveTab] = useState<Difficulty>("MEDIUM");
  const [drafts, setDrafts] = useState<Record<Difficulty, string[]>>({
    EASY: [],
    MEDIUM: [],
    HARD: [],
  });
  const [dirtyTabs, setDirtyTabs] = useState<Record<Difficulty, boolean>>({
    EASY: false,
    MEDIUM: false,
    HARD: false,
  });
  const [challengeDifficulty, setChallengeDifficulty] = useState<
    Record<string, Difficulty>
  >({});
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [editingTarget, setEditingTarget] = useState<{
    captureId: string;
    speciesId: string;
    speciesName: string;
    moves: string[];
    ability: string | null;
    expectedVersion?: number;
    customSaveEndpoint?: string;
    titleOverride?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const d = await api<DashboardData>("gym-leader/dashboard");
    setData(d);
    setDrafts((prev) => ({
      EASY: dirtyTabs.EASY
        ? prev.EASY
        : (d.difficultyTeams?.EASY?.members ?? []).map((m) => m.captureId),
      MEDIUM: dirtyTabs.MEDIUM
        ? prev.MEDIUM
        : (d.difficultyTeams?.MEDIUM?.members ?? []).map((m) => m.captureId),
      HARD: dirtyTabs.HARD
        ? prev.HARD
        : (d.difficultyTeams?.HARD?.members ?? []).map((m) => m.captureId),
    }));
  };

  useEffect(() => {
    void load().catch((e) => setMessage((e as Error).message));
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load().catch(() => {});
    }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyTabs.EASY, dirtyTabs.MEDIUM, dirtyTabs.HARD]);

  const collectionById = useMemo(
    () => new Map((data?.collection || []).map((c) => [c.id, c])),
    [data?.collection],
  );

  const filteredCollection = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.collection || []).filter((c) => {
      if (q && !c.species.name.toLowerCase().includes(q)) return false;
      if (
        typeFilter &&
        !c.species.types.includes(typeFilter) &&
        c.gymCategory !== typeFilter
      ) {
        return false;
      }
      return true;
    });
  }, [data?.collection, search, typeFilter]);

  async function runAction(
    path: string,
    body: unknown,
    method = "POST",
    successMsg = "Saved.",
  ) {
    setBusy(true);
    setMessage("");
    try {
      await api(path, method, body);
      await load();
      setMessage(successMsg);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveDifficultyTeam(diff: Difficulty) {
    if (!data || !data.difficultyTeams) return;
    const savedTeam = data.difficultyTeams[diff];
    const savedByCapture = new Map(
      savedTeam.members.map((m) => [m.captureId, m]),
    );
    const members = drafts[diff].map((captureId) => {
      const existing = savedByCapture.get(captureId);
      const cap = collectionById.get(captureId);
      return {
        captureId,
        moves: existing?.moves?.length
          ? existing.moves
          : cap?.effectiveMoves || cap?.moves,
        ability: existing ? existing.ability : cap?.ability ?? null,
      };
    });
    setBusy(true);
    setMessage("");
    try {
      await api(`gym-leader/difficulty-teams/${diff}`, "PATCH", {
        members,
        expectedVersion: savedTeam.version,
      });
      setDirtyTabs((prev) => ({ ...prev, [diff]: false }));
      await load();
      setMessage(`${DIFFICULTY_META[diff].label} team saved and validated.`);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const maxTeam = data?.rules?.maxTeam ?? 6;
  const activeTeamSummary = data?.difficultyTeams?.[activeTab];
  const activeDraft = drafts[activeTab];

  // Official Gym, Sub Leader, or Team Rocket Scoped Representative Dashboard
  if (
    data &&
    (data.gym?.category === "OFFICIAL_GYM" ||
      data.gym?.category === "TEAM_ROCKET" ||
      !data.gym ||
      data.auth?.isSubstitute)
  ) {
    const auth = data.auth;
    const isOfficial = data.gym?.category === "OFFICIAL_GYM";
    const isRocket = data.gym?.category === "TEAM_ROCKET";
    const repRoleLabel =
      auth?.userRole === "SUB_LEADER"
        ? "Sub Leader"
        : auth?.userRole === "TEAM_ROCKET_MEMBER"
          ? "Team Rocket Member"
          : "Gym Leader";
    const posLabel = auth?.leaderPosition ? `Leader ${auth.leaderPosition}` : null;
    const pendingChallenges = (data.challenges || []).filter((c) => c.status === "PENDING");
    const activeChallenge = (data.challenges || []).find(
      (c) => c.battle && ["PREPARING", "QUEUED", "ACTIVE"].includes(c.battle.status),
    );
    const selectedOfficialTeam = data.officialTeams?.[activeTab];
    const canAcceptOfficial = Boolean(
      auth?.authorized && data.gym?.available && selectedOfficialTeam?.ready,
    );

    return (
      <>
        <div className="page-heading">
          <div className="row" style={{ alignItems: "center", gap: 12 }}>
            {data.gym?.badgeMeta && (
              <OfficialBadgeIcon
                code={data.gym.officialCode}
                color={data.gym.badgeMeta.color}
                secondaryColor={data.gym.badgeMeta.secondaryColor}
                icon={data.gym.badgeMeta.icon}
                earned={true}
                size={48}
              />
            )}
            <div>
              <span className="eyebrow">
                {repRoleLabel.toUpperCase()} {posLabel ? `· ${posLabel.toUpperCase()}` : ""}
              </span>
              <h1 style={{ margin: "2px 0" }}>
                {data.gym?.name || "Representative Field Desk"}
              </h1>
            </div>
          </div>
        </div>

        {auth?.isSubstitute && (
          <div
            className="panel"
            role="status"
            style={{
              marginBottom: 14,
              borderColor: auth.authorized ? "#22c55e" : "#f59e0b",
              background: auth.authorized
                ? "rgba(34, 197, 94, 0.1)"
                : "rgba(245, 158, 11, 0.1)",
            }}
          >
            <strong>
              {auth.authorized
                ? `You are currently covering ${auth.establishmentName} — Leader ${auth.leaderPosition}`
                : auth.reason ||
                  `You are assigned to ${auth.establishmentName || "an official gym"} but are not currently activated as a substitute.`}
            </strong>
          </div>
        )}

        {!auth?.isSubstitute && auth && !auth.authorized && (
          <div className="panel" role="alert" style={{ marginBottom: 14, borderColor: "#f59e0b" }}>
            <strong>{auth.reason || "Your representative position is currently inactive."}</strong>
          </div>
        )}

        {message && <p role="status">{message}</p>}

        {data.gym && auth?.authorized && (
          <section className="panel" style={{ marginBottom: 16 }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <div>
                <span className="eyebrow">CHALLENGE ENTRY CODE</span>
                <h2 style={{ margin: "2px 0", letterSpacing: 4 }}>{data.entryCode}</h2>
                <span className="fine">
                  Gym status: {data.gym.available ? "Open" : "Closed by Admin"} · Your availability:{" "}
                  {data.gym.positionAvailable ? "Available" : "Away"}
                </span>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    "gym-leader/availability",
                    { available: !data.gym?.positionAvailable },
                    "PATCH",
                    `Availability set to ${!data.gym?.positionAvailable ? "Available" : "Away"}.`,
                  )
                }
              >
                {data.gym.positionAvailable ? "Set Myself Away" : "Set Myself Available"}
              </button>
            </div>
          </section>
        )}

        {activeChallenge?.battle && (
          <section className="panel" style={{ marginBottom: 16, borderColor: "#6366f1" }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <span className="eyebrow">ACTIVE BATTLE</span>
                <h3 style={{ margin: "2px 0" }}>
                  Battle in progress ({activeChallenge.battle.difficulty || "Standard"})
                </h3>
              </div>
              <Link className="button" href={`/battle/${activeChallenge.battle.id}`}>
                Enter Battle <Swords size={16} />
              </Link>
            </div>
          </section>
        )}

        {isOfficial && data.officialTeams && (
          <section className="panel" style={{ marginBottom: 16 }}>
            <span className="eyebrow">SHARED OFFICIAL DIFFICULTY TEAMS (ADMIN-CONTROLLED)</span>
            <p className="fine">
              All authorized representatives of {data.gym?.name} share these three predefined 3-Pokémon teams. Select a Ready difficulty when accepting a challenge.
            </p>
            <div className="capture-grid">
              {DIFFICULTIES.map((d) => {
                const t = data.officialTeams![d];
                return (
                  <div
                    key={d}
                    className="panel capture-card"
                    style={{
                      borderColor: activeTab === d ? "#6366f1" : undefined,
                      opacity: t.ready ? 1 : 0.72,
                    }}
                  >
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                      <strong>{t.label}</strong>
                      <span className="pill">{t.statusLabel}</span>
                    </div>
                    {t.slots.map((s) => (
                      <div key={s.allocationId} className="row" style={{ alignItems: "center", gap: 8, marginTop: 6 }}>
                        <img src={`/sprites/${s.speciesId}.png`} alt={s.speciesName} width={36} height={36} />
                        <div>
                          <strong>{s.speciesName}</strong>
                          <div className="fine">{s.moves.join(" · ")}</div>
                        </div>
                      </div>
                    ))}
                    {t.ready && (
                      <button
                        type="button"
                        className={activeTab === d ? "" : "secondary"}
                        style={{ marginTop: 8 }}
                        onClick={() => setActiveTab(d)}
                      >
                        {activeTab === d ? "Selected for Next Battle" : `Select ${t.label}`}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {data.gym && (
          <section className="panel" style={{ marginBottom: 16 }}>
            <span className="eyebrow">
              {isRocket ? "TEAM ROCKET ALLOTTED POKÉMON" : `${data.gym.name.toUpperCase()} ALLOTTED POKÉMON`} ({data.gymAllocations?.length ?? 0})
            </span>
            <div className="row" style={{ flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              {(data.gymAllocations || []).map((a) => (
                <span key={a.id} className="pill">
                  <img
                    src={`/sprites/${a.speciesId}.png`}
                    alt={a.species.name}
                    width={22}
                    height={22}
                    style={{ verticalAlign: "middle", marginRight: 6 }}
                  />
                  {a.species.name} ({a.species.types.join("/")})
                </span>
              ))}
              {(!data.gymAllocations || data.gymAllocations.length === 0) && (
                <span className="fine">No Pokémon allotted to this establishment yet.</span>
              )}
            </div>
          </section>
        )}

        <section className="panel" style={{ marginBottom: 16 }}>
          <span className="eyebrow">INCOMING CHALLENGES ({pendingChallenges.length})</span>
          {pendingChallenges.length === 0 && <p className="fine">No pending challenges right now.</p>}
          {pendingChallenges.map((c) => (
            <div key={c.id} className="list-row">
              <strong>Challenger {c.trainerId.slice(-6)}</strong>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  disabled={busy || (isOfficial ? !canAcceptOfficial : !auth?.authorized)}
                  onClick={() =>
                    runAction(
                      `gym-leader/challenges/${c.id}/accept`,
                      isOfficial ? { difficulty: activeTab } : {},
                      "POST",
                      "Challenge accepted! Battle ready.",
                    )
                  }
                >
                  {isOfficial
                    ? `Accept (${DIFFICULTY_META[activeTab].label})`
                    : "Accept Team Rocket Battle"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      `gym-leader/challenges/${c.id}/decline`,
                      {},
                      "POST",
                      "Challenge declined.",
                    )
                  }
                >
                  Decline
                </button>
              </div>
            </div>
          ))}
        </section>

        <section className="panel">
          <span className="eyebrow">RECENT BATTLE HISTORY ({data.battleHistory.length})</span>
          {data.battleHistory.slice(0, 10).map((b) => (
            <div key={b.id} className="list-row">
              <span>
                {b.difficulty || "Standard"} · {b.status}
              </span>
              <Link className="button secondary" href={`/battle/${b.id}`}>
                View
              </Link>
            </div>
          ))}
        </section>
      </>
    );
  }

  if (!data || !data.gym || !data.difficultyTeams) {
    return (
      <div className="page-heading">
        <span className="eyebrow">REPRESENTATIVE FIELD DESK</span>
        <h1>Loading your dashboard…</h1>
        {message && <p role="status">{message}</p>}
      </div>
    );
  }
  const legacyGym = data.gym;
  const legacyTeams = data.difficultyTeams;

  return (
    <>
      <div className="page-heading">
        <span className="eyebrow">GYM LEADER FIELD DESK</span>
        <h1>{legacyGym.name || "Your gym dashboard"}</h1>
        <p>
          Manage your owned Pokémon collection, configure Easy / Medium / Hard
          battle teams independently, and select a difficulty for every
          challenger.
        </p>
      </div>
      {message && <p role="status">{message}</p>}

      {editingTarget && (
        <MovesetEditor
          key={`${editingTarget.captureId}-${editingTarget.customSaveEndpoint || "default"}`}
          mode="trainer"
          captureId={editingTarget.captureId}
          speciesId={editingTarget.speciesId}
          speciesName={editingTarget.speciesName}
          initialMoves={editingTarget.moves}
          initialAbility={editingTarget.ability}
          expectedVersion={editingTarget.expectedVersion}
          customSaveEndpoint={editingTarget.customSaveEndpoint}
          titleOverride={editingTarget.titleOverride}
          onSaved={load}
          onClose={() => setEditingTarget(null)}
        />
      )}

      {data && (
        <>
          <section className="panel">
            <div className="actions">
              <button
                disabled={busy}
                onClick={() =>
                  void runAction(
                    "gym-leader/availability",
                    { available: !legacyGym.available },
                    "PATCH",
                    legacyGym.available
                      ? "Gym is now offline."
                      : "Gym is now open for challenges.",
                  )
                }
              >
                {legacyGym.available ? "Go offline" : "Open for challenges"}
              </button>
              <label className="inline">
                Default battle difficulty:
                <select
                  aria-label="Preferred default difficulty"
                  value={data.gym.defaultDifficulty}
                  disabled={busy}
                  onChange={(e) =>
                    void runAction(
                      "gym-leader/preferences",
                      { defaultDifficulty: e.target.value },
                      "PATCH",
                      "Preferred default difficulty saved.",
                    )
                  }
                >
                  {DIFFICULTIES.map((d) => (
                    <option key={d} value={d}>
                      {DIFFICULTY_META[d].label} Team
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <h2>Gym entry code</h2>
            <p className="fine">
              Give trainers this code to challenge your gym. It rotates every 10
              minutes.
            </p>
            <strong>{data.entryCode}</strong>
          </section>

          <section className="panel">
            <h2>
              <Swords size={20} /> Incoming challenges
            </h2>
            {!data.challenges.length ? (
              <p className="fine">No challenges in your queue yet.</p>
            ) : (
              data.challenges.map((c) => {
                const selectedDiff =
                  challengeDifficulty[c.id] || legacyGym.defaultDifficulty;
                const chosenTeam = legacyTeams[selectedDiff];
                return (
                  <div className="list-row" key={c.id}>
                    <div>
                      <strong>Trainer {c.trainerId.slice(-6)}</strong>
                      <small>
                        {c.status}
                        {c.battle?.difficulty
                          ? ` · ${c.battle.difficulty} difficulty`
                          : ""}
                      </small>
                    </div>
                    {c.status === "PENDING" && (
                      <div className="actions">
                        {DIFFICULTIES.map((d) => {
                          const t = legacyTeams[d];
                          return (
                            <button
                              key={d}
                              type="button"
                              className={selectedDiff === d ? "" : "secondary"}
                              onClick={() =>
                                setChallengeDifficulty((prev) => ({
                                  ...prev,
                                  [c.id]: d,
                                }))
                              }
                            >
                              {DIFFICULTY_META[d].label} ({t.members.length})
                              {t.valid ? " ✓" : " !"}
                            </button>
                          );
                        })}
                        <button
                          disabled={busy || !chosenTeam.valid}
                          title={chosenTeam.validationError || undefined}
                          onClick={() =>
                            void runAction(
                              `gym-leader/challenges/${c.id}/accept`,
                              { difficulty: selectedDiff },
                              "POST",
                              `Challenge accepted with ${selectedDiff} team.`,
                            )
                          }
                        >
                          Accept ({DIFFICULTY_META[selectedDiff].label})
                        </button>
                        <button
                          className="quiet"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              `gym-leader/challenges/${c.id}/decline`,
                              {},
                              "POST",
                              "Challenge declined.",
                            )
                          }
                        >
                          Decline
                        </button>
                      </div>
                    )}
                    {c.battle && (
                      <Link
                        className="button secondary"
                        href={`/battle/${c.battle.id}`}
                      >
                        Enter battle
                      </Link>
                    )}
                  </div>
                );
              })
            )}
          </section>

          <section className="panel">
            <div className="section-head">
              <div>
                <span className="eyebrow">DIFFICULTY TEAM BUILDER</span>
                <h2>Team configurations</h2>
              </div>
              <div className="actions">
                {DIFFICULTIES.map((d) => {
                  const summary = legacyTeams[d];
                  return (
                    <button
                      key={d}
                      type="button"
                      className={activeTab === d ? "" : "secondary"}
                      onClick={() => setActiveTab(d)}
                    >
                      {DIFFICULTY_META[d].label} ({drafts[d].length}/{maxTeam})
                      {summary.valid && <Check size={14} />}
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="fine">{DIFFICULTY_META[activeTab].hint}</p>
            {activeTeamSummary && (
              <p className="fine">
                <strong>Status:</strong>{" "}
                {activeTeamSummary.valid
                  ? `Ready for battle (${activeTeamSummary.members.length} Pokémon · Lead: ${activeTeamSummary.members[0]?.speciesName})`
                  : activeTeamSummary.validationError}
                {activeTeamSummary.sharedWeaknesses.length > 0 &&
                  ` · Shared weaknesses: ${activeTeamSummary.sharedWeaknesses
                    .map((w) => `${w.type} (${w.count})`)
                    .join(", ")}`}
              </p>
            )}

            <div className="team-slots">
              {Array.from({ length: maxTeam }, (_, idx) => {
                const capId = activeDraft[idx];
                const cap = capId ? collectionById.get(capId) : undefined;
                const savedMember = activeTeamSummary?.members.find(
                  (m) => m.captureId === capId,
                );
                const moves = savedMember?.moves?.length
                  ? savedMember.moves
                  : cap?.effectiveMoves || cap?.moves || [];
                return (
                  <div
                    className={`team-slot ${cap ? "filled" : ""}`}
                    key={`${activeTab}-${idx}`}
                  >
                    {cap ? (
                      <>
                        <div className="actions">
                          {eventSpecies.includes(cap.speciesId) && (
                            <img
                              src={`/sprites/${cap.speciesId}.png`}
                              alt={cap.species.name}
                              width={48}
                              height={48}
                              loading="lazy"
                              decoding="async"
                              style={{ imageRendering: "pixelated" }}
                            />
                          )}
                          <div>
                            <strong>
                              {idx === 0 ? "Lead · " : `#${idx + 1} `}
                              {cap.species.name}
                            </strong>
                            <div className="fine">
                              {cap.species.types.join(" / ")}
                            </div>
                          </div>
                        </div>
                        <div className="move-pills">
                          {moves.map((m) => (
                            <span className="move-pill" key={m}>
                              {m}
                            </span>
                          ))}
                        </div>
                        <div className="actions">
                          {savedMember && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() =>
                                setEditingTarget({
                                  captureId: cap.id,
                                  speciesId: cap.speciesId,
                                  speciesName: cap.species.name,
                                  moves,
                                  ability: savedMember.ability ?? cap.ability,
                                  expectedVersion: activeTeamSummary?.version,
                                  customSaveEndpoint: `gym-leader/difficulty-teams/${activeTab}/members/${cap.id}/moveset`,
                                  titleOverride: `${activeTab} TEAM MOVESET OVERRIDE`,
                                })
                              }
                            >
                              Customize {DIFFICULTY_META[activeTab].label} moves
                            </button>
                          )}
                          {idx > 0 && (
                            <button
                              type="button"
                              className="quiet"
                              onClick={() => {
                                const next = [...activeDraft];
                                [next[idx - 1], next[idx]] = [
                                  next[idx],
                                  next[idx - 1],
                                ];
                                setDrafts((p) => ({ ...p, [activeTab]: next }));
                                setDirtyTabs((p) => ({ ...p, [activeTab]: true }));
                              }}
                            >
                              Move left
                            </button>
                          )}
                          <button
                            type="button"
                            className="quiet"
                            onClick={() => {
                              setDrafts((p) => ({
                                ...p,
                                [activeTab]: activeDraft.filter(
                                  (x) => x !== cap.id,
                                ),
                              }));
                              setDirtyTabs((p) => ({ ...p, [activeTab]: true }));
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <Plus size={24} />
                        <small>SLOT {idx + 1}</small>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="actions">
              <button
                disabled={busy}
                onClick={() => void saveDifficultyTeam(activeTab)}
              >
                Save {DIFFICULTY_META[activeTab].label} team
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || !activeTeamSummary?.members.length}
                onClick={() =>
                  void runAction(
                    `gym-leader/difficulty-teams/${activeTab}/reset`,
                    {},
                    "POST",
                    `${DIFFICULTY_META[activeTab].label} movesets reset to recommended.`,
                  )
                }
              >
                Reset {DIFFICULTY_META[activeTab].label} movesets
              </button>
            </div>
          </section>

          <section className="panel">
            <h2>
              <Shield size={20} /> My Pokémon ({data.collection.length})
            </h2>
            <p className="fine">
              All Pokémon allocated to your account or captured by you. The same
              Pokémon can be reused across Easy, Medium, and Hard with
              independent team-specific movesets.
            </p>
            <div className="filters">
              <input
                aria-label="Search my Pokémon"
                placeholder="Search by name…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                aria-label="Filter my Pokémon by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
              >
                <option value="">All types</option>
                {Array.from(
                  new Set(data.collection.flatMap((c) => c.species.types)),
                )
                  .sort()
                  .map((t) => (
                    <option key={t}>{t}</option>
                  ))}
              </select>
            </div>
            {!filteredCollection.length ? (
              <p className="fine">
                No allocated Pokémon yet. Ask an administrator to allocate
                Pokémon to your collection.
              </p>
            ) : (
              <div className="capture-grid">
                {filteredCollection.map((c) => {
                  const inActive = activeDraft.includes(c.id);
                  return (
                    <div className="panel capture-card" key={c.id}>
                      <div className="card-top">
                        <div className="actions">
                          {eventSpecies.includes(c.speciesId) && (
                            <img
                              src={`/sprites/${c.speciesId}.png`}
                              alt={c.species.name}
                              width={48}
                              height={48}
                              loading="lazy"
                              decoding="async"
                              style={{ imageRendering: "pixelated" }}
                            />
                          )}
                          <div>
                            <strong>{c.species.name}</strong>
                            <div className="fine">
                              {c.species.types.join(" / ")} ·{" "}
                              {c.source === "ADMIN_ALLOCATION"
                                ? "Allocated"
                                : "Captured"}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="move-pills">
                        {(c.effectiveMoves || c.moves).map((m) => (
                          <span className="move-pill" key={m}>
                            {m}
                          </span>
                        ))}
                      </div>
                      <div className="actions">
                        <button
                          type="button"
                          className="secondary"
                          disabled={inActive || activeDraft.length >= maxTeam}
                          onClick={() => {
                            setDrafts((p) => ({
                              ...p,
                              [activeTab]: [...activeDraft, c.id],
                            }));
                            setDirtyTabs((p) => ({ ...p, [activeTab]: true }));
                          }}
                        >
                          {inActive
                            ? `In ${DIFFICULTY_META[activeTab].label}`
                            : `Add to ${DIFFICULTY_META[activeTab].label}`}
                        </button>
                        <button
                          type="button"
                          className="quiet"
                          onClick={() =>
                            setEditingTarget({
                              captureId: c.id,
                              speciesId: c.speciesId,
                              speciesName: c.species.name,
                              moves: c.effectiveMoves || c.moves,
                              ability: c.ability,
                              expectedVersion: c.movesetVersion,
                            })
                          }
                        >
                          Default moves
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <h2>Battle history</h2>
            {!data.battleHistory.length ? (
              <p className="fine">No gym battles completed yet.</p>
            ) : (
              data.battleHistory.map((b) => (
                <div className="list-row" key={b.id}>
                  <strong>
                    Trainer {b.trainerId.slice(-6)} ·{" "}
                    {b.difficulty || "MEDIUM"}
                  </strong>
                  <span>
                    {b.status} ·{" "}
                    {new Date(b.createdAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}
                  </span>
                  <Link className="text-link" href={`/battle/${b.id}`}>
                    View →
                  </Link>
                </div>
              ))
            )}
          </section>
        </>
      )}
    </>
  );
}
