"use client";
import { useEffect, useMemo, useState } from "react";
import { OfficialBadgeIcon, type OfficialBadgeItem } from "./official-badge";

type Difficulty = "EASY" | "MEDIUM" | "HARD";
const DIFFS: Difficulty[] = ["EASY", "MEDIUM", "HARD"];

type AdminUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  disabled: boolean;
};

type Allocation = {
  id: string;
  speciesId: string;
  name: string;
  types: string[];
  num: number;
};

type TeamSlot = {
  allocationId: string;
  position: number;
  speciesId: string;
  speciesName: string;
  types: string[];
  moves: string[];
  ability: string | null;
};

type OfficialTeamSummary = {
  id: string;
  difficulty: Difficulty;
  label: string;
  version: number;
  count: number;
  requiredCount: number;
  status: "NOT_CONFIGURED" | "INCOMPLETE" | "INVALID" | "READY";
  statusLabel: string;
  ready: boolean;
  validationError: string | null;
  slots: TeamSlot[];
};

type OfficialGymReport = {
  id: string;
  officialCode: string;
  name: string;
  type: string;
  badgeName: string;
  badgeMeta: OfficialBadgeItem | null;
  available: boolean;
  leader1: { id: string; name: string; email: string; available: boolean } | null;
  leader2: { id: string; name: string; email: string; available: boolean } | null;
  subLeaders: { id: string; userId: string; name: string; email: string; position: number | null; status: string }[];
  activeSubstitutions: number;
  allocatedPokemonCount: number;
  allocations: Allocation[];
  teams: Record<Difficulty, OfficialTeamSummary>;
  activeBattles: number;
  pendingChallenges: number;
  ready: boolean;
  issues: string[];
};

type TeamRocketReport = {
  id: string;
  name: string;
  type: string;
  description: string;
  available: boolean;
  reward: number;
  allocatedPokemonCount: number;
  allocations: Allocation[];
  members: { id: string; userId: string; name: string; email: string; availability:string }[];
  activeBattles: number;
  pendingChallenges: number;
};

type OverviewPayload = {
  officialGymsCount: number;
  readyGymsCount: number;
  totalConfiguredTeams: number;
  requiredTeams: number;
  eventReady: boolean;
  outstanding: string[];
  officialGyms: OfficialGymReport[];
  teamRocketEncounters: TeamRocketReport[];
  roleCounts: Record<string, number>;
};

async function req<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: method === "GET" ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function GymHistory({gymId,official=false}:{gymId:string;official?:boolean}){
  const [data,setData]=useState<{challenges:{id:string;time:string;trainer:string;leader?:string;status:string;difficulty?:string}[];badges:{id:string;time:string;name:string}[]}|null>(null);
  const [error,setError]=useState("");
  return <details onToggle={e=>{if(e.currentTarget.open)void req<NonNullable<typeof data>>("admin/gyms/"+gymId+"/history").then(setData).catch(e=>setError(e.message));}}>
    <summary>Challenge and battle history</summary>
    {error && <p role="alert">{error}</p>}
    {data ? <><ul>{data.challenges.map(c=><li key={c.id}>{new Date(c.time).toLocaleString()} · {c.trainer}{c.leader && " vs "+c.leader} · {c.status} {c.difficulty}</li>)}</ul>
    {!data.challenges.length && <p>No challenges yet.</p>}
    {official && <><h3>Badges awarded</h3>{data.badges.length ? <ul>{data.badges.map(b=><li key={b.id}>{b.name} · {new Date(b.time).toLocaleString()}</li>)}</ul>:<p>No badges awarded yet.</p>}</>}</>:<p>Loading history…</p>}
  </details>;
}

export function OfficialGymsAdminPanel({
  users,
  species,
}: {
  users: AdminUser[];
  species: { id: string; name: string; num: number }[];
}) {
  const [ov, setOv] = useState<OverviewPayload | null>(null);
  const [selectedGymId, setSelectedGymId] = useState("");
  const [teamTab, setTeamTab] = useState<Difficulty>("EASY");
  const [allocPick, setAllocPick] = useState("");
  const [subUserId, setSubUserId] = useState("");
  const [subPos, setSubPos] = useState<1 | 2>(1);
  const [draftSlots, setDraftSlots] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    req<OverviewPayload>("admin/official-overview")
      .then((d) => {
        setOv(d);
        if (!selectedGymId && d.officialGyms[0]) setSelectedGymId(d.officialGyms[0].id);
      })
      .catch((e) => setMsg((e as Error).message));

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedGym = useMemo(
    () => ov?.officialGyms.find((g) => g.id === selectedGymId) ?? ov?.officialGyms[0] ?? null,
    [ov, selectedGymId],
  );

  useEffect(() => {
    if (!selectedGym) return;
    const t = selectedGym.teams[teamTab];
    setDraftSlots(t ? t.slots.map((s) => s.allocationId) : []);
  }, [selectedGym, teamTab]);

  const leaderUsers = users.filter((u) => ["GYM_LEADER", "ADMIN"].includes(u.role) && !u.disabled);
  const subUsers = users.filter((u) => u.role === "SUB_LEADER" && !u.disabled);

  async function runAction(fn: () => Promise<unknown>, okMsg: string) {
    setBusy(true);
    setMsg("");
    try {
      await fn();
      setMsg(okMsg);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!ov) return <p className="fine">Loading 8 permanent Official Gyms…</p>;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="panel">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <span className="eyebrow">OFFICIAL EVENT READINESS</span>
            <h2 style={{ margin: "4px 0" }}>
              {ov.readyGymsCount}/{ov.officialGymsCount} Official Gyms Ready · {ov.totalConfiguredTeams}/{ov.requiredTeams} Teams Complete
            </h2>
          </div>
          <button type="button" className="secondary" onClick={load} disabled={busy}>
            Refresh
          </button>
        </div>
        {msg && <p role="status" style={{ fontWeight: 600 }}>{msg}</p>}
        <div className="capture-grid" style={{ marginTop: 12 }}>
          {ov.officialGyms.map((g) => (
            <div
              key={g.id}
              className="panel capture-card"
              style={{
                cursor: "pointer",
                borderColor: selectedGym?.id === g.id ? g.badgeMeta?.color || "#6366f1" : undefined,
              }}
              onClick={() => setSelectedGymId(g.id)}
            >
              <div className="row" style={{ alignItems: "center", gap: 10 }}>
                {g.badgeMeta && (
                  <OfficialBadgeIcon
                    code={g.officialCode}
                    color={g.badgeMeta.color}
                    secondaryColor={g.badgeMeta.secondaryColor}
                    icon={g.badgeMeta.icon}
                    earned={true}
                    size={34}
                  />
                )}
                <div>
                  <strong>{g.name}</strong>
                  <div className="fine">
                    {g.type} · {g.available ? "Open" : "Closed"} · {g.ready ? "READY" : "INCOMPLETE"}
                  </div>
                </div>
              </div>
              <span className="fine">
                L1: {g.leader1 ? `${g.leader1.name}${g.leader1.available ? " (avail)" : ""}` : "Unassigned"} · L2: {g.leader2 ? `${g.leader2.name}${g.leader2.available ? " (avail)" : ""}` : "Unassigned"}
              </span>
              <span className="fine">
                Roster: {g.allocatedPokemonCount} Pokémon · Subs: {g.subLeaders.length} ({g.activeSubstitutions} active)
              </span>
              <span className="fine">
                Easy: {g.teams.EASY.count}/3 · Med: {g.teams.MEDIUM.count}/3 · Hard: {g.teams.HARD.count}/3 · Battles: {g.activeBattles}
              </span>
            </div>
          ))}
        </div>
      </section>

      {selectedGym && (
        <section className="panel">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <div className="row" style={{ alignItems: "center", gap: 12 }}>
              {selectedGym.badgeMeta && (
                <OfficialBadgeIcon
                  code={selectedGym.officialCode}
                  color={selectedGym.badgeMeta.color}
                  secondaryColor={selectedGym.badgeMeta.secondaryColor}
                  icon={selectedGym.badgeMeta.icon}
                  earned={true}
                  size={44}
                />
              )}
              <div>
                <h2 style={{ margin: 0 }}>{selectedGym.name} Configuration</h2>
                <span className="fine">
                  Permanent ID: {selectedGym.officialCode} · Badge: {selectedGym.badgeName} · Queue: {selectedGym.pendingChallenges} · Active Battles: {selectedGym.activeBattles}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                runAction(
                  () =>
                    req(`admin/official-gyms/${selectedGym.id}/leaders`, "POST", {
                      available: !selectedGym.available,
                    }),
                  `${selectedGym.name} is now ${!selectedGym.available ? "OPEN" : "CLOSED"}.`,
                )
              }
            >
              {selectedGym.available ? "Close Gym" : "Open Gym"}
            </button>
          </div>

          <GymHistory key={selectedGym.id} gymId={selectedGym.id} official/>
          <div className="capture-grid" style={{ marginTop: 14 }}>
            <div className="panel capture-card">
              <span className="eyebrow">PERMANENT LEADERS (2 SLOTS)</span>
              <label>
                Primary Gym Leader
                <select
                  value={selectedGym.leader1?.id || ""}
                  disabled={busy}
                  onChange={(e) =>
                    runAction(
                      () =>
                        req(`admin/official-gyms/${selectedGym.id}/leaders`, "POST", {
                          leaderId: e.target.value || null,
                        }),
                      "Updated Primary Gym Leader.",
                    )
                  }
                >
                  <option value="">Unassigned</option>
                  {leaderUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sub-Leader
                <select
                  value={selectedGym.leader2?.id || ""}
                  disabled={busy}
                  onChange={(e) =>
                    runAction(
                      () =>
                        req(`admin/official-gyms/${selectedGym.id}/leaders`, "POST", {
                          coLeaderId: e.target.value || null,
                        }),
                      "Updated Sub-Leader.",
                    )
                  }
                >
                  <option value="">Unassigned</option>
                  {[...leaderUsers, ...subUsers].map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="panel capture-card">
              <span className="eyebrow">SUB LEADER SUBSTITUTION</span>
              <label>
                Sub Leader Account
                <select value={subUserId} onChange={(e) => setSubUserId(e.target.value)}>
                  <option value="">Select Sub Leader</option>
                  {subUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Leader Position to Cover
                <select value={subPos} onChange={(e) => setSubPos(Number(e.target.value) as 1 | 2)}>
                  <option value={1}>Leader 1</option>
                  <option value={2}>Leader 2</option>
                </select>
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || !subUserId}
                  onClick={() =>
                    runAction(
                      () =>
                        req("admin/sub-leaders/assign", "POST", {
                          userId: subUserId,
                          gymId: selectedGym.id,
                        }),
                      "Assigned Sub Leader eligibility.",
                    )
                  }
                >
                  Assign Eligible
                </button>
                <button
                  type="button"
                  disabled={busy || !subUserId}
                  onClick={() =>
                    runAction(
                      () =>
                        req("admin/sub-leaders/activate", "POST", {
                          userId: subUserId,
                          gymId: selectedGym.id,
                          position: subPos,
                        }),
                      `Activated Sub Leader for Leader ${subPos}.`,
                    )
                  }
                >
                  Activate Cover
                </button>
              </div>
              {selectedGym.subLeaders.map((s) => (
                <div key={s.id} className="row" style={{ justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                  <span className="fine">
                    {s.name} — {s.status}{s.position ? ` (L${s.position})` : ""}
                  </span>
                  {["ACTIVE", "PENDING"].includes(s.status) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => req(`admin/sub-leaders/${s.id}/end`, "POST", {}),
                          `Ended substitution for ${s.name}.`,
                        )
                      }
                    >
                      End Cover
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="panel" style={{ marginTop: 14 }}>
            <span className="eyebrow">GYM-SCOPED POKÉMON ALLOCATIONS ({selectedGym.allocatedPokemonCount} ALLOTTED)</span>
            <p className="fine">
              Only Pokémon allotted to {selectedGym.name} can be added to its Easy, Medium, and Hard teams. Personal captures never override gym allocations.
            </p>
            <div className="row" style={{ gap: 8, alignItems: "flex-end", marginBottom: 10 }}>
              <label style={{ flex: 1 }}>
                Add {selectedGym.type}-eligible Pokémon from 150 Catalog
                <input
                  list="official-alloc-species"
                  value={allocPick}
                  onChange={(e) => setAllocPick(e.target.value)}
                  placeholder="Type species name or ID (e.g. charizard)"
                />
                <datalist id="official-alloc-species">
                  {species.map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.num} {s.name}
                    </option>
                  ))}
                </datalist>
              </label>
              <button
                type="button"
                disabled={busy || !allocPick.trim()}
                onClick={() => {
                  const val = allocPick.trim().toLowerCase();
                  const found = species.find((s) => s.id === val || s.name.toLowerCase() === val);
                  const sid = found ? found.id : val;
                  void runAction(
                    () =>
                      req(`admin/gyms/${selectedGym.id}/allocations`, "POST", {
                        speciesIds: [sid],
                      }),
                    `Allocated ${sid} to ${selectedGym.name}.`,
                  ).then(() => setAllocPick(""));
                }}
              >
                Allocate to Gym
              </button>
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {selectedGym.allocations.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () => req(`admin/gyms/${selectedGym.id}/allocations/${a.id}`, "DELETE", {}),
                      `Removed ${a.name} from ${selectedGym.name}.`,
                    )
                  }
                >
                  <img
                    src={`/sprites/${a.speciesId}.png`}
                    alt={a.name}
                    width={24}
                    height={24}
                    style={{ verticalAlign: "middle", marginRight: 6 }}
                  />
                  {a.name} ({a.types.join("/")}) ×
                </button>
              ))}
              {selectedGym.allocations.length === 0 && (
                <span className="fine">No Pokémon allotted yet.</span>
              )}
            </div>
          </div>

          <div className="panel" style={{ marginTop: 14 }}>
            <span className="eyebrow">SHARED OFFICIAL DIFFICULTY TEAM BUILDER (EXACTLY 3 POKÉMON)</span>
            <div className="row" style={{ gap: 8, margin: "10px 0" }}>
              {DIFFS.map((d) => {
                const t = selectedGym.teams[d];
                return (
                  <button
                    key={d}
                    type="button"
                    className={teamTab === d ? "" : "secondary"}
                    onClick={() => setTeamTab(d)}
                  >
                    {t.label} ({t.count}/3)
                  </button>
                );
              })}
            </div>
            <p className="fine">
              Status: <strong>{selectedGym.teams[teamTab].statusLabel}</strong> (v{selectedGym.teams[teamTab].version})
            </p>
            <div className="capture-grid">
              {[0, 1, 2].map((slotIdx) => {
                const currentAllocId = draftSlots[slotIdx] || "";
                const savedSlot=selectedGym.teams[teamTab].slots.find(s=>s.allocationId===currentAllocId);
                const alloc = selectedGym.allocations.find((a) => a.id === currentAllocId);
                return (
                  <div key={slotIdx} className="panel capture-card">
                    <span className="eyebrow">POKÉMON SLOT {slotIdx + 1}</span>
                    {alloc && (
                      <div className="row" style={{ alignItems: "center", gap: 8 }}>
                        <img src={`/sprites/${alloc.speciesId}.png`} alt={alloc.name} width={44} height={44} />
                        <div>
                          <strong>{alloc.name}</strong>
                          <div className="fine">{alloc.types.join(" / ")}</div>
                        </div>
                      </div>
                    )}
                    {savedSlot && <details><summary>Inspect configuration</summary><p>{savedSlot.ability} · {savedSlot.moves.join(" · ")}</p></details>}
                    <select
                      value={currentAllocId}
                      onChange={(e) => {
                        const next = [...draftSlots];
                        next[slotIdx] = e.target.value;
                        setDraftSlots(next.filter(Boolean));
                      }}
                    >
                      <option value="">Empty slot</option>
                      {selectedGym.allocations
                        .filter((a) => a.id === currentAllocId || !draftSlots.includes(a.id))
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.types.join("/")})
                          </option>
                        ))}
                    </select>
                  </div>
                );
              })}
            </div>
            <div className="row" style={{ gap: 8, marginTop: 12 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      req(`admin/official-gyms/${selectedGym.id}/teams/${teamTab}`, "PUT", {
                        slots: draftSlots.filter(Boolean).map((allocationId) => ({ allocationId })),
                        expectedVersion: selectedGym.teams[teamTab].version,
                      }),
                    `Saved ${selectedGym.name} ${teamTab} Team.`,
                  )
                }
              >
                Save {selectedGym.teams[teamTab].label}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || draftSlots.length === 0}
                onClick={() => setDraftSlots([])}
              >
                Clear Slots
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

export function TeamRocketAdminPanel({
  users,
  species,
}: {
  users: AdminUser[];
  species: { id: string; name: string; num: number }[];
}) {
  const [ov, setOv] = useState<OverviewPayload | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("Team Rocket campus encounter.");
  const [reward, setReward] = useState(75);
  const [allocPick, setAllocPick] = useState<Record<string, string>>({});
  const [memberPick, setMemberPick] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    req<OverviewPayload>("admin/official-overview")
      .then(setOv)
      .catch((e) => setMsg((e as Error).message));

  useEffect(() => {
    void load();
  }, []);

  const rocketUsers = users.filter((u) => u.role === "TEAM_ROCKET_MEMBER" && !u.disabled);

  async function runAction(fn: () => Promise<unknown>, okMsg: string) {
    setBusy(true);
    setMsg("");
    try {
      await fn();
      setMsg(okMsg);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="panel">
        <span className="eyebrow">TEAM ROCKET ENCOUNTERS (SEPARATE FROM OFFICIAL BADGES)</span>
        <h2>Create Team Rocket Encounter</h2>
        {msg && <p role="status">{msg}</p>}
        <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label>
            Encounter Name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Team Rocket Hideout" />
          </label>
          <label>
            Description
            <input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </label>
          <label>
            Reward Points
            <input type="number" min={0} max={1000} value={reward} onChange={(e) => setReward(Number(e.target.value))} />
          </label>
          <button
            type="button"
            disabled={busy || name.trim().length < 2}
            onClick={() =>
              runAction(
                () =>
                  req("admin/team-rocket", "POST", {
                    name: name.trim(),
                    description: desc.trim(),
                    reward,
                    available: false,
                  }),
                `Created Team Rocket encounter "${name.trim()}".`,
              ).then(() => setName(""))
            }
          >
            Create Encounter
          </button>
        </div>
      </section>

      {ov?.teamRocketEncounters.map((enc) => (
        <section key={enc.id} className="panel">
          <GymHistory gymId={enc.id}/>
          <details><summary>Edit encounter</summary><form onSubmit={e=>{
            e.preventDefault();const fields=new FormData(e.currentTarget);
            void runAction(()=>req("admin/team-rocket","POST",{id:enc.id,name:fields.get("name"),description:fields.get("description"),reward:Number(fields.get("reward")),available:enc.available}),"Encounter updated.");
          }}>
            <label>Name<input name="name" defaultValue={enc.name} required minLength={2} maxLength={60}/></label>
            <label>Description<input name="description" defaultValue={enc.description} maxLength={300}/></label>
            <label>Reward points<input name="reward" type="number" min={0} max={1000} defaultValue={enc.reward} required/></label>
            <button disabled={busy}>Save encounter</button>
          </form></details>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <strong>{enc.name}</strong> · {enc.available ? "Active" : "Disabled"} · {enc.reward} pts (No Official Badge)
              <div className="fine">
                Members: {enc.members.length} · Allotted Pokémon: {enc.allocatedPokemonCount} · Active Battles: {enc.activeBattles}
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                runAction(
                  () =>
                    req("admin/team-rocket", "POST", {
                      id: enc.id,
                      name: enc.name,
                      description: enc.description,
                      reward: enc.reward,
                      available: !enc.available,
                    }),
                  `${enc.name} is now ${!enc.available ? "Active" : "Disabled"}.`,
                )
              }
            >
              {enc.available ? "Disable" : "Enable"}
            </button>
            <button className="secondary" disabled={busy} onClick={()=>{
              if(window.confirm("Archive "+enc.name+"? Battle history will be kept."))
                void runAction(()=>req("admin/gyms/"+enc.id,"DELETE",{reason:"Archive encounter"}),"Encounter archived.");
            }}>Archive encounter</button>
          </div>
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <select
              value={memberPick[enc.id] || ""}
              onChange={(e) => setMemberPick({ ...memberPick, [enc.id]: e.target.value })}
            >
              <option value="">Assign Team Rocket Member…</option>
              {rocketUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="secondary"
              disabled={busy || !memberPick[enc.id]}
              onClick={() =>
                runAction(
                  () =>
                    req(`admin/team-rocket/${enc.id}/members`, "POST", {
                      userId: memberPick[enc.id],
                      active: true,
                    }),
                  `Assigned member to ${enc.name}.`,
                )
              }
            >
              Add Member
            </button>
            <input
              list="rocket-species-list"
              value={allocPick[enc.id] || ""}
              onChange={(e) => setAllocPick({ ...allocPick, [enc.id]: e.target.value })}
              placeholder="Allocate Pokémon ID…"
            />
            <datalist id="rocket-species-list">
              {species.map((s) => (
                <option key={s.id} value={s.id}>
                  #{s.num} {s.name}
                </option>
              ))}
            </datalist>
            <button
              type="button"
              className="secondary"
              disabled={busy || !(allocPick[enc.id] || "").trim()}
              onClick={() =>
                runAction(
                  () =>
                    req(`admin/gyms/${enc.id}/allocations`, "POST", {
                      speciesIds: [(allocPick[enc.id] || "").trim().toLowerCase()],
                    }),
                  `Allocated Pokémon to ${enc.name}.`,
                ).then(() => setAllocPick({ ...allocPick, [enc.id]: "" }))
              }
            >
              Allocate Pokémon
            </button>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {enc.members.map((m) => (
              <button
                key={m.id}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () =>
                      req(`admin/team-rocket/${enc.id}/members`, "POST", {
                        userId: m.userId,
                        active: false,
                      }),
                    `Removed ${m.name} from ${enc.name}.`,
                  )
                }
              >
                {m.name} · {m.availability} ×
              </button>
            ))}
            {enc.allocations.map((a) => (
              <button
                key={a.id}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () => req(`admin/gyms/${enc.id}/allocations/${a.id}`, "DELETE", {}),
                    `Removed ${a.name} from ${enc.name}.`,
                  )
                }
              >
                {a.name} ×
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
