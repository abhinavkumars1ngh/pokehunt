"use client";
import { useEffect, useState } from "react";
import { api } from "./hunt-app";
import eligibleSpecies from "../lib/gym-eligible-species.json";
import { OfficialGymsAdminPanel, TeamRocketAdminPanel } from "./official-admin";
const gymEligible = new Set(eligibleSpecies);
type Overview = {
  event: {
    phase: string;
    paused: boolean;
    huntingOverlap: boolean;
    announcement: string;
    minTeam: number;
    maxTeam: number;
    generation: number;
    battleFormat: string;
    levelCap: number;
    bannedPokemon: string[];
    bannedMoves: string[];
    restrictedAbilities: string[];
    restrictedItems: string[];
    permittedMethods: string[];
    movesetCustomizationEnabled: boolean;
    enforceOfficialLearnsets: boolean;
    campusFreeLearnset: boolean;
    customRulesNote: string;
  };
  users: {
    id: string;
    name: string;
    email: string;
    role: string;
    disabled: boolean;
  }[];
  encounters: {
    randomPool: boolean;
    id: string;
    location: string;
    hint: string;
    active: boolean;
    claims: number;
    maxClaims: number | null;
    species: { name: string };
  }[];
  species: { id: string; name: string; num: number }[];
  gyms: {
    id: string;
    name: string;
    type: string;
    leaderId: string | null;
    coLeaderId?: string | null;
    description: string; badgeName: string;
    roster: string[];
  }[];
  battles: {
    id: string;
    status: string;
    createdAt: string;
    heartbeat: string | null;
  }[];
  audit: { id: string; action: string; reason: string; createdAt: string }[];
};
export function Admin() {
  const [data, setData] = useState<Overview | null>(null);
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState("encounters");
  const [reason, setReason] = useState("Campus event preparation");
  const [speciesId, setSpeciesId] = useState("pikachu");
  const [location, setLocation] = useState("");
  const [hint, setHint] = useState("");
  const [limit, setLimit] = useState("");
  const [expiry, setExpiry] = useState("");
  const [issued, setIssued] = useState<{ token: string; url: string }[]>([]);
  const [mode, setMode] = useState("url");
  const [gymName, setGymName] = useState("");
  const [gymEdit, setGymEdit] = useState("");
  const [gymType, setGymType] = useState("Electric");
  const [leader, setLeader] = useState("");
  const [coLeader, setCoLeader] = useState("");
  const [roster, setRoster] = useState("pikachu");
  const [description,setDescription] = useState("");
  const [badge,setBadge] = useState("");
  const [pick,setPick] = useState("");
  function selectGym(id:string) {
    const g = data?.gyms.find(g=>g.id===id);
    setGymEdit(id); setGymName(g?.name || ""); setGymType(g?.type || "Electric");
    setLeader(g?.leaderId || ""); setCoLeader(g?.coLeaderId || ""); setRoster(g?.roster.join(",") || "pikachu");
    setDescription(g?.description || ""); setBadge(g?.badgeName || ""); setPick("");
  }
  const [editingPlayer,setEditingPlayer] = useState("");
  const [resetScopes, setResetScopes] = useState<Record<string,string>>({});
  const [busy, setBusy] = useState(false);
  const load = () => api<Overview>("admin/overview").then(setData);
  useEffect(() => {
    void load().catch((e) => setMessage(e.message));
  }, []);
  async function mutate(
    path: string,
    method: string,
    body: Record<string, unknown>,
  ) {
    setBusy(true);
    try {
      const result = await api<{ token?: string; url?: string }>(path, method, {
        ...body,
        reason,
      });
      if (result.token && result.url)
        setIssued((v) => [...v, { token: result.token!, url: result.url! }]);
      await load();
      setMessage("Saved. The action has been recorded in the audit log.");
      return true;
    } catch (e) {
      setMessage((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function download(format: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tokens: issued.map((i) => i.token),
          format,
          mode,
          reason,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `pokehunt-encounters.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <span className="eyebrow">ORGANISER FIELD DESK</span>
        <h1>Make the adventure happen.</h1>
        <p>Manage encounters, event phases, people and gyms.</p>
      </div>
      <div className="filters">
        {["official-gyms", "team-rocket", "people", "encounters", "event", "gyms", "allocations", "monitor", "audit"].map(
          (t) => (
            <button
              className={tab === t ? "" : "secondary"}
              key={t}
              onClick={() => setTab(t)}
            >
              {t === "official-gyms"
                ? "Official Gyms"
                : t === "team-rocket"
                  ? "Team Rocket"
                  : t === "gyms"
                    ? "Legacy Gyms"
                    : t}
            </button>
          ),
        )}
      </div>
      <label>
        Audit reason
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          minLength={5}
          maxLength={300}
        />
      </label>
      {tab !== "gyms" && <p role="status">{message}</p>}
      {data && (
        <>
          {tab === "encounters" && (
            <>
              <div className="detail-layout">
                <form
                  className="panel"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await mutate("admin/encounters", "POST", {
                      speciesId,
                      location,
                      hint,
                      maxClaims: limit ? Number(limit) : null,
                      expiresAt: expiry ? new Date(expiry).toISOString() : null,
                    });
                  }}
                >
                  <h2>Create a hidden encounter</h2>
                  <label>
                    Pokémon
                    <select
                      value={speciesId}
                      onChange={(e) => setSpeciesId(e.target.value)}
                    >
                      {data.species.map((s) => (
                        <option key={s.id} value={s.id}>
                          #{s.num} {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => mutate("admin/pool", "POST", { speciesId })}
                  >
                    Enable selected Pokémon in event pool
                  </button>
                  <label>
                    Private location
                    <input
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      required
                      maxLength={200}
                    />
                  </label>
                  <label>
                    Public hint
                    <input
                      value={hint}
                      onChange={(e) => setHint(e.target.value)}
                      maxLength={200}
                    />
                  </label>
                  <label>
                    Global claim limit (blank = unlimited)
                    <input
                      type="number"
                      min={1}
                      value={limit}
                      onChange={(e) => setLimit(e.target.value)}
                    />
                  </label>
                  <label>
                    Expires at (your device’s local time)
                    <input
                      type="datetime-local"
                      value={expiry}
                      onChange={(e) => setExpiry(e.target.value)}
                    />
                  </label>
                  <button disabled={busy || reason.length < 5}>
                    Generate random station code
                  </button>
                </form>
                <section className="panel">
                  <h2>Print your QR cards</h2>
                  <p>
                    New secrets appear only in this session. Download before
                    leaving. To print an older encounter again, rotate its code
                    below.
                  </p>
                  <label>
                    QR contents
                    <select
                      value={mode}
                      onChange={(e) => setMode(e.target.value)}
                    >
                      <option value="url">
                        Website link — works with any phone camera
                      </option>
                      <option value="text">
                        POKEHUNT text — scan inside the app
                      </option>
                    </select>
                  </label>
                  <div className="actions">
                    {["png", "svg", "pdf"].map((f) => (
                      <button
                        key={f}
                        className="secondary"
                        disabled={!issued.length || busy}
                        onClick={() => download(f)}
                      >
                        Download {f.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <p className="fine">
                    PNG/SVG export the first issued code; PDF includes all codes
                    in this session, up to 24.
                  </p>
                  {issued.map((i, n) => (
                    <details key={i.token}>
                      <summary>Encounter code {n + 1}</summary>
                      <code className="secret">
                        {mode === "url" ? i.url : `POKEHUNT:${i.token}`}
                      </code>
                      <a href={i.url}>Preview encounter →</a>
                    </details>
                  ))}
                </section>
              </div>
              <h2>Encounter registry</h2>
              {data.encounters.map((e) => (
                <div className="list-row" key={e.id}>
                  <div>
                    <strong>{e.randomPool ? "Random Pokémon station" : e.species.name}</strong>
                    <small>
                      {e.location} · {e.claims}/{e.maxClaims ?? "∞"} claims
                    </small>
                  </div>
                  <span>{e.active ? "Active" : "Inactive"}</span>
                  <div className="actions">
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        mutate(`admin/encounters/${e.id}`, "PATCH", {
                          active: !e.active,
                        })
                      }
                    >
                      {e.active ? "Deactivate" : "Activate"}
                    </button>
                    <button
                      className="quiet"
                      disabled={busy}
                      onClick={() => {
                        if (
                          confirm(
                            "Replace this QR secret? Previously printed copies will stop working.",
                          )
                        )
                          void mutate(`admin/encounters/${e.id}`, "PATCH", {
                            rotate: true,
                            active: true,
                          });
                      }}
                    >
                      Rotate code
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
          {tab === "event" && (
            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate("admin/event", "PATCH", data.event);
              }}
            >
              <h2>Event controls</h2>
              <label>
                Phase
                <select
                  value={data.event.phase}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: { ...data.event, phase: e.target.value },
                    })
                  }
                >
                  {[
                    "REGISTRATION",
                    "HUNTING",
                    "BATTLING",
                    "FINALS",
                    "COMPLETED",
                  ].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={data.event.paused}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: { ...data.event, paused: e.target.checked },
                    })
                  }
                />
                Emergency pause new captures and battles
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={data.event.huntingOverlap}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        huntingOverlap: e.target.checked,
                      },
                    })
                  }
                />
                Allow hunting during battling
              </label>
              <label>
                Announcement
                <input
                  value={data.event.announcement}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: { ...data.event, announcement: e.target.value },
                    })
                  }
                />
              </label>
              <div className="actions">
                {(["minTeam", "maxTeam"] as const).map((k) => (
                  <label key={k}>
                    {k === "minTeam" ? "Minimum" : "Maximum"} team size
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={data.event[k]}
                      onChange={(e) =>
                        setData({
                          ...data,
                          event: { ...data.event, [k]: Number(e.target.value) },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <h3>Battle &amp; moveset rules</h3>
              <p className="fine">
                Applied consistently to both trainers and gym leaders.
              </p>
              <div className="actions">
                <label>
                  Supported generation
                  <select
                    value={data.event.generation ?? 9}
                    onChange={(e) => {
                      const generation = Number(e.target.value);
                      setData({
                        ...data,
                        event: {
                          ...data.event,
                          generation,
                          battleFormat: `gen${generation}ou`,
                        },
                      });
                    }}
                  >
                    {[9, 8, 7, 6, 5, 4, 3, 2, 1].map((g) => (
                      <option key={g} value={g}>
                        Generation {g}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Battle format
                  <select
                    value={data.event.battleFormat || "gen9ou"}
                    onChange={(e) =>
                      setData({
                        ...data,
                        event: { ...data.event, battleFormat: e.target.value },
                      })
                    }
                  >
                    {[
                      "gen9ou",
                      "gen9uu",
                      "gen9anythinggoes",
                      "gen9nationaldex",
                      "gen8ou",
                      "gen7ou",
                      "gen6ou",
                      "gen5ou",
                      "gen4ou",
                      "gen3ou",
                      "gen2ou",
                      "gen1ou",
                    ].map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {fmt.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Level cap
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={data.event.levelCap ?? 50}
                    onChange={(e) =>
                      setData({
                        ...data,
                        event: {
                          ...data.event,
                          levelCap: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={data.event.movesetCustomizationEnabled ?? true}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        movesetCustomizationEnabled: e.target.checked,
                      },
                    })
                  }
                />
                Enable custom moveset editor for trainers and gym leaders
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={data.event.enforceOfficialLearnsets ?? true}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        enforceOfficialLearnsets: e.target.checked,
                      },
                    })
                  }
                />
                Enforce official Pokémon learnset &amp; format restrictions
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={data.event.campusFreeLearnset ?? true}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        campusFreeLearnset: e.target.checked,
                      },
                    })
                  }
                />
                Campus open learnset (select any legally obtainable move without TM/level grinding)
              </label>
              <fieldset>
                <legend>Permitted move acquisition methods</legend>
                <div className="actions">
                  {(
                    [
                      ["level-up", "Level-up"],
                      ["tm", "TM / HM"],
                      ["egg", "Egg"],
                      ["tutor", "Move Tutor"],
                      ["evolution", "Evolution"],
                      ["form", "Form-specific"],
                      ["event", "Event"],
                    ] as const
                  ).map(([methodId, label]) => {
                    const current = data.event.permittedMethods || [];
                    const checked = current.includes(methodId);
                    return (
                      <label className="inline" key={methodId}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? Array.from(new Set([...current, methodId]))
                              : current.filter((m) => m !== methodId);
                            if (next.length > 0) {
                              setData({
                                ...data,
                                event: { ...data.event, permittedMethods: next },
                              });
                            }
                          }}
                        />
                        {label}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              <label>
                Banned Pokémon &amp; forms (comma-separated)
                <input
                  placeholder="e.g. mewtwo, charizardmegax"
                  value={(data.event.bannedPokemon || []).join(", ")}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        bannedPokemon: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                />
              </label>
              <label>
                Banned moves (comma-separated)
                <input
                  placeholder="e.g. spore, batonpass, doubleteam"
                  value={(data.event.bannedMoves || []).join(", ")}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        bannedMoves: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                />
              </label>
              <label>
                Restricted abilities (comma-separated)
                <input
                  placeholder="e.g. moody, shadowtag"
                  value={(data.event.restrictedAbilities || []).join(", ")}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        restrictedAbilities: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                />
              </label>
              <label>
                Restricted items (comma-separated)
                <input
                  placeholder="e.g. kingsrock, brightpowder"
                  value={(data.event.restrictedItems || []).join(", ")}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: {
                        ...data.event,
                        restrictedItems: e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      },
                    })
                  }
                />
              </label>
              <label>
                Custom event rules documentation
                <textarea
                  rows={3}
                  maxLength={1000}
                  placeholder="Document any intentional custom campus rules…"
                  value={data.event.customRulesNote || ""}
                  onChange={(e) =>
                    setData({
                      ...data,
                      event: { ...data.event, customRulesNote: e.target.value },
                    })
                  }
                />
              </label>
              <button disabled={busy}>Save event settings</button>
            </form>
          )}
          {tab === "people" && (
            <section className="panel">
              <h2>Participants & access</h2>
              {data.users.map((u) => (
                <div className="list-row" key={u.id}>
                  <div>
                    <strong>{u.name}</strong>
                    <small>{u.email}</small>
                  </div>
                  <select
                    aria-label={`Role for ${u.name}`}
                    value={u.role}
                    onChange={(e) =>
                      setData({
                        ...data,
                        users: data.users.map((x) =>
                          x.id === u.id ? { ...x, role: e.target.value } : x,
                        ),
                      })
                    }
                  >
                    {["TRAINER", "GYM_LEADER", "SUB_LEADER", "TEAM_ROCKET_MEMBER", "ADMIN"].map((r) => (
                      <option key={r} value={r}>
                        {r === "SUB_LEADER"
                          ? "Sub Leader"
                          : r === "TEAM_ROCKET_MEMBER"
                            ? "Team Rocket Member"
                            : r === "GYM_LEADER"
                              ? "Gym Leader"
                              : r === "ADMIN"
                                ? "Administrator"
                                : "Trainer"}
                      </option>
                    ))}
                  </select>
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={u.disabled}
                      onChange={(e) =>
                        setData({
                          ...data,
                          users: data.users.map((x) =>
                            x.id === u.id
                              ? { ...x, disabled: e.target.checked }
                              : x,
                          ),
                        })
                      }
                    />
                    Disabled
                  </label>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      mutate("admin/users", "PATCH", {
                        id: u.id,
                        role: u.role,
                        disabled: u.disabled,
                      })
                    }
                  >
                    Save
                  </button>
                  <div>
                    <button className="secondary" onClick={()=>setEditingPlayer(editingPlayer===u.id ? "" : u.id)}>{editingPlayer===u.id ? "Close teams" : "Manage teams"}</button>
                    {editingPlayer===u.id && <PlayerTeams key={u.id} player={u} reason={reason}/>}
                  </div>
                  <div>
                    <select aria-label={`Progress to reset for ${u.email}`} value={resetScopes[u.id] || ""} onChange={e=>setResetScopes({...resetScopes,[u.id]:e.target.value})}>
                      <option value="">Choose progress to reset</option>
                      <option value="points">Points only</option>
                      <option value="teams">Teams and pending challenges</option>
                      <option value="collection">Pokémon, teams and capture points</option>
                      <option value="badges">Badges and badge points</option>
                      <option value="all">All points, teams, Pokémon and badges</option>
                    </select>
                    <button type="button" className="secondary" disabled={busy || !resetScopes[u.id]} onClick={async()=>{
                      const scope = resetScopes[u.id];
                      const effects: Record<string,string> = {points:"all points",teams:"all teams and pending trainer challenges",collection:"all catches, teams, pending trainer challenges and capture points (stations can be claimed again)",badges:"all badges and badge points",all:"all points, catches, teams, pending trainer challenges and badges (stations can be claimed again)"};
                      if (!window.confirm(`Permanently reset ${effects[scope]} for ${u.name} (${u.email})?`)) return;
                      if(await mutate("admin/users/"+u.id+"/reset","POST",{scope})) setResetScopes(prev=>({...prev,[u.id]:""}));
                    }}>Reset player progress</button>
                  </div>
                </div>
              ))}
            </section>
          )}
          {tab === "official-gyms" && (
            <OfficialGymsAdminPanel users={data.users} species={data.species} />
          )}
          {tab === "team-rocket" && (
            <TeamRocketAdminPanel users={data.users} species={data.species} />
          )}
          {tab === "gyms" && (
            <>
            <GymReadinessPanel />
            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                const ids = roster.split(",").filter(Boolean);
                if (pick.trim()) {
                  const value = pick.trim().toLowerCase();
                  const species = data.species.find(s => s.id === value || s.name.toLowerCase() === value);
                  if (!species || !gymEligible.has(species.id)) {setMessage("Choose a suggested Pokémon that supports gym battles.");return;}
                  if (!ids.includes(species.id)) ids.push(species.id);
                }
                if (ids.length < 1 || ids.length > 12) {setMessage("Choose 1–12 Pokémon for the leader.");return;}
                void mutate(
                  gymEdit ? `admin/gyms/${gymEdit}` : "admin/gyms",
                  gymEdit ? "PATCH" : "POST",
                  {
                    name: gymName.trim(),
                    type: gymType,
                    description,
                    badgeName: badge.trim() || `${gymName.trim().slice(0,44)} Badge`,
                    leaderId: leader || null,
                    coLeaderId: coLeader || null,
                    roster: ids,
                  },
                ).then(ok => {if (ok) {if (!gymEdit) selectGym(""); else {setRoster(ids.join(","));setPick("");} setMessage(gymEdit ? "Gym updated." : "Gym created.");}});
              }}
            >
              <h2>{gymEdit ? "Edit gym" : "Create a gym"}</h2>
              <label>
                Choose gym
                <select
                  value={gymEdit}
                  onChange={(e) => selectGym(e.target.value)}
                >
                  <option value="">New gym</option>
                  {data.gyms.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input
                  required minLength={2} maxLength={50}
                  value={gymName}
                  onChange={(e) => setGymName(e.target.value)}
                />
              </label>
              <label>
                Type theme
                <select value={gymType} onChange={e=>setGymType(e.target.value)}>
                  {Array.from(new Set([gymType,...("Normal Fire Water Electric Grass Ice Fighting Poison Ground Flying Psychic Bug Rock Ghost Dragon Dark Steel Fairy".split(" "))])).map(t=><option key={t}>{t}</option>)}
                </select>
              </label>
              <label>Description<input value={description} maxLength={300} onChange={e=>setDescription(e.target.value)} /></label>
              <label>Badge name<input value={badge} placeholder={gymName+" Badge"} maxLength={50} onChange={e=>setBadge(e.target.value)} /></label>
              <label>
                Primary Gym Leader
                <select
                  value={leader}
                  onChange={(e) => setLeader(e.target.value)}
                >
                  <option value="">Assign later</option>
                  {data.users
                    .filter((u) => ["GYM_LEADER","ADMIN"].includes(u.role) && !u.disabled && u.id !== coLeader && !data.gyms.some(g=>g.id!==gymEdit && (g.leaderId===u.id || g.coLeaderId===u.id)))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Co-Leader (2nd Independent Leader)
                <select
                  value={coLeader}
                  onChange={(e) => setCoLeader(e.target.value)}
                >
                  <option value="">None / assign later</option>
                  {data.users
                    .filter((u) => ["GYM_LEADER","ADMIN"].includes(u.role) && !u.disabled && u.id !== leader && !data.gyms.some(g=>g.id!==gymEdit && (g.leaderId===u.id || g.coLeaderId===u.id)))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
              </label>
              <fieldset><legend>Leader Pokémon</legend>
                <p>Mix any types. Choose up to 12 battle-ready Pokémon. After a roster change, the first six form the starting team.</p>
                {roster.split(",").filter(Boolean).map(id=><button key={id} type="button" className="secondary" aria-label={"Remove "+id} onClick={()=>setRoster(roster.split(",").filter(s=>s!==id).join(","))}>{data.species.find(s=>s.id===id)?.name || id} ×</button>)}
                <label>Add Pokémon<input list="gym-species" value={pick} onChange={e=>setPick(e.target.value)} /></label>
                <datalist id="gym-species">{data.species.filter(s=>gymEligible.has(s.id)).map(s=><option key={s.id} value={s.name}/>)}</datalist>
                <button type="button" className="secondary" disabled={busy || roster.split(",").filter(Boolean).length>=12} onClick={()=>{
                  const value=pick.trim().toLowerCase();
                  const species=data.species.find(s=>s.id===value || s.name.toLowerCase()===value);
                  if(!species || !gymEligible.has(species.id)) {setMessage("Choose a suggested Pokémon that supports gym battles.");return;}
                  if(roster.split(",").includes(species.id)) {setMessage("Choose a Pokémon that is not already on this roster.");return;}
                  setRoster([roster,species.id].filter(Boolean).join(","));setPick("");
                }}>Add to roster</button>
              </fieldset>
              <button disabled={busy}>
                {gymEdit ? "Save gym" : "Create gym"}
              </button>
              {gymEdit && <button type="button" className="secondary" disabled={busy} onClick={async()=>{
                const name=data.gyms.find(g=>g.id===gymEdit)?.name;
                if(window.confirm("Delete "+name+" and close its pending challenges? Earned badges and battle history will be kept.")){
                  if(await mutate("admin/gyms/"+gymEdit,"DELETE",{})) selectGym("");
                }
              }}>Delete gym</button>}
              <p role="status">{message}</p>
              <h3>Published gyms</h3>
              {data.gyms.map((g) => (
                <button type="button" className="secondary" key={g.id} onClick={()=>selectGym(g.id)}>Edit {g.name}</button>
              ))}
            </form>
            </>
          )}
          {tab === "allocations" && (
            <LeaderAllocations
              leaders={data.users.filter(
                (u) => ["GYM_LEADER", "ADMIN"].includes(u.role) && !u.disabled,
              )}
              reason={reason}
            />
          )}
          {tab === "monitor" && (
            <section className="panel">
              <h2>Battle &amp; infrastructure monitor</h2>
              <button
                className="secondary"
                onClick={() => load().catch((e) => setMessage(e.message))}
              >
                Refresh
              </button>
              <LiveMetrics />
              <h3>Recent battles</h3>
              {data.battles.map((b) => (
                <div className="list-row" key={b.id}>
                  <code>{b.id.slice(-8)}</code>
                  <strong>{b.status}</strong>
                  <small>
                    Heartbeat{" "}
                    {b.heartbeat
                      ? new Date(b.heartbeat).toLocaleTimeString("en-IN", {
                          timeZone: "Asia/Kolkata",
                        })
                      : "—"}
                  </small>
                </div>
              ))}
            </section>
          )}
          {tab === "audit" && (
            <section className="panel">
              <h2>Audit trail</h2>
              {data.audit.map((a) => (
                <div className="list-row" key={a.id}>
                  <strong>{a.action}</strong>
                  <span>{a.reason}</span>
                  <small>
                    {new Date(a.createdAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}{" "}
                    IST
                  </small>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
}

type PlayerTeam = {id:string;name:string;active:boolean;members:{captureId:string}[]};
type TeamOptions = {pokedex:{id:string;name:string}[];teams:PlayerTeam[];captures:{id:string;species:{name:string}}[]};
function PlayerTeams({player,reason}:{player:{id:string;name:string};reason:string}) {
  const path = "admin/users/"+player.id+"/teams";
  const [options,setOptions]=useState<TeamOptions|null>(null);
  const [id,setId]=useState("");
  const [name,setName]=useState("");
  const [slots,setSlots]=useState<string[]>([]);
  const [activate,setActivate]=useState(false);
  const [message,setMessage]=useState("");
  const [saving,setSaving]=useState(false);
  function select(team?:PlayerTeam) {
    setId(team?.id || ""); setName(team?.name || ""); setSlots(team?.members.map(m=>m.captureId) || []); setActivate(!!team?.active);
  }
  useEffect(()=>{let live=true;api<TeamOptions>(path).then(d=>{if(live){setOptions(d);select(d.teams.find(t=>t.active)||d.teams[0]);}}).catch(e=>{if(live)setMessage(e.message)});return ()=>{live=false}},[path]);
  return <fieldset disabled={saving}><legend>{player.name}’s teams</legend>
    {options && <>
      <label>Team<select value={id} onChange={e=>select(options.teams.find(t=>t.id===e.target.value))}><option value="">New team</option>{options.teams.map(t=><option key={t.id} value={t.id}>{t.name}{t.active?" (active)":""}</option>)}</select></label>
      <label>Team name<input maxLength={32} value={name} onChange={e=>setName(e.target.value)}/></label>
      {slots.map((value,i)=><div key={i}><label>Slot {i+1}<select value={value} onChange={e=>setSlots(slots.map((v,j)=>j===i?e.target.value:v))}><option value="">Choose Pokémon</option><optgroup label="Player’s collection">{options.captures.map(c=><option key={c.id} value={c.id} disabled={c.id!==value && slots.includes(c.id)}>{c.species.name}</option>)}</optgroup><optgroup label="Event Pokédex">{options.pokedex.filter(s=>!options.captures.some(c=>c.species.name===s.name)).map(s=><option key={s.id} value={"dex:"+s.id} disabled={value!=="dex:"+s.id && slots.includes("dex:"+s.id)}>{s.name}</option>)}</optgroup></select></label>
        <button className="secondary" disabled={i===0} onClick={()=>{const next=[...slots];[next[i-1],next[i]]=[next[i],next[i-1]];setSlots(next)}}>Move up</button>
        <button className="secondary" onClick={()=>setSlots(slots.filter((_,j)=>j!==i))}>Remove slot</button></div>)}
      <p>Saving a Pokédex pick adds it to this player’s collection and awards the usual catch points.</p>
      <button className="secondary" disabled={slots.length>=6||slots.includes("")} onClick={()=>setSlots([...slots,""])}>Add slot</button>
      <label><input type="checkbox" checked={activate} disabled={options.teams.some(t=>t.id===id && t.active)} onChange={e=>setActivate(e.target.checked)}/> Use as active team</label>
      <button disabled={!name.trim() || !slots.length || slots.includes("") || reason.trim().length<5} onClick={async()=>{
        setSaving(true);setMessage("");
        try {const saved=await api<{id:string}>(path,"POST",{teamId:id||null,name,captureIds:slots,activate,reason});const d=await api<TeamOptions>(path);setOptions(d);select(d.teams.find(t=>t.id===saved.id));setMessage("Team saved.");}
        catch(e){setMessage((e as Error).message)}finally{setSaving(false)}
      }}>Save team</button>
    </>}
    <p role="status">{message || (!options?"Loading teams…":"")}</p>
  </fieldset>;
}


type AllocationData = {
  catalog: {
    speciesId: string;
    gymCategory: string;
    rarity: string;
    species: {
      id: string;
      num: number;
      name: string;
      types: string[];
      gen: number;
    };
  }[];
  captures: {
    id: string;
    speciesId: string;
    source: string;
    revokedAt: string | null;
    createdAt: string;
    species: { id: string; name: string; types: string[] };
  }[];
  history: {
    id: string;
    operationId: string;
    speciesId: string;
    action: string;
    reason: string;
    createdAt: string;
  }[];
};

function LeaderAllocations({
  leaders,
  reason,
}: {
  leaders: { id: string; name: string; email: string }[];
  reason: string;
}) {
  const [leaderId, setLeaderId] = useState(leaders[0]?.id || "");
  const [data, setData] = useState<AllocationData | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [genFilter, setGenFilter] = useState("");
  const [rarityFilter, setRarityFilter] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async (id: string) => {
    if (!id) return;
    setData(await api<AllocationData>(`admin/allocations/${id}`));
  };

  useEffect(() => {
    if (leaderId) {
      void load(leaderId).catch((e) => setStatus((e as Error).message));
    }
  }, [leaderId]);

  const filtered = (data?.catalog || []).filter((entry) => {
    if (
      query &&
      !entry.species.name.toLowerCase().includes(query.trim().toLowerCase())
    )
      return false;
    if (catFilter && entry.gymCategory !== catFilter) return false;
    if (typeFilter && !entry.species.types.includes(typeFilter)) return false;
    if (genFilter && entry.species.gen !== Number(genFilter)) return false;
    if (rarityFilter && entry.rarity !== rarityFilter) return false;
    return true;
  });

  const activeCaptures = (data?.captures || []).filter((c) => !c.revokedAt);

  async function allocate() {
    if (!leaderId || !selected.length || reason.trim().length < 5) return;
    setBusy(true);
    setStatus("");
    try {
      const opId = `alloc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await api<{ createdCount: number }>(
        "admin/allocations",
        "POST",
        {
          leaderId,
          speciesIds: selected,
          operationId: opId,
          reason,
        },
      );
      setSelected([]);
      await load(leaderId);
      setStatus(`Allocated ${res.createdCount} Pokémon to gym leader.`);
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(captureId: string) {
    if (reason.trim().length < 5) return;
    setBusy(true);
    setStatus("");
    try {
      await api(`admin/allocations/${captureId}`, "DELETE", { reason });
      await load(leaderId);
      setStatus("Allocation revoked.");
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>Gym leader Pokémon allocations</h2>
      <p className="fine">
        Allocate persistent owned Pokémon from the 150-species catalog directly
        to a gym leader&apos;s collection for their Easy, Medium, and Hard teams.
      </p>
      <label>
        Select gym leader
        <select
          value={leaderId}
          onChange={(e) => {
            setLeaderId(e.target.value);
            setSelected([]);
          }}
        >
          <option value="">Choose a gym leader</option>
          {leaders.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name} ({l.email})
            </option>
          ))}
        </select>
      </label>
      {status && <p role="status">{status}</p>}

      {data && (
        <>
          <h3>Current collection ({activeCaptures.length} Pokémon)</h3>
          <div className="capture-grid">
            {activeCaptures.map((c) => (
              <div className="panel capture-card" key={c.id}>
                <div className="actions">
                  <img
                    src={`/sprites/${c.speciesId}.png`}
                    alt={c.species.name}
                    width={40}
                    height={40}
                    loading="lazy"
                    style={{ imageRendering: "pixelated" }}
                  />
                  <div>
                    <strong>{c.species.name}</strong>
                    <div className="fine">
                      {c.species.types.join(" / ")} ·{" "}
                      {c.source === "ADMIN_ALLOCATION"
                        ? "Admin allocated"
                        : "QR capture"}
                    </div>
                  </div>
                </div>
                {c.source === "ADMIN_ALLOCATION" && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy || reason.trim().length < 5}
                    onClick={() => void revoke(c.id)}
                  >
                    Revoke allocation
                  </button>
                )}
              </div>
            ))}
          </div>

          <h3>Browse 150-Pokémon catalog ({filtered.length} shown)</h3>
          <div className="filters">
            <input
              aria-label="Search catalog Pokémon"
              placeholder="Search by name…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              aria-label="Filter by gym category"
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
            >
              <option value="">All gym categories</option>
              {Array.from(new Set(data.catalog.map((c) => c.gymCategory)))
                .filter(Boolean)
                .sort()
                .map((cat) => (
                  <option key={cat}>{cat}</option>
                ))}
            </select>
            <select
              aria-label="Filter by official type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="">All official types</option>
              {Array.from(new Set(data.catalog.flatMap((c) => c.species.types)))
                .sort()
                .map((t) => (
                  <option key={t}>{t}</option>
                ))}
            </select>
            <select
              aria-label="Filter by generation"
              value={genFilter}
              onChange={(e) => setGenFilter(e.target.value)}
            >
              <option value="">All gens</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((g) => (
                <option key={g} value={g}>
                  Gen {g}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by rarity"
              value={rarityFilter}
              onChange={(e) => setRarityFilter(e.target.value)}
            >
              <option value="">All rarities</option>
              <option value="COMMON">COMMON</option>
              <option value="RARE">RARE</option>
            </select>
          </div>
          <div className="actions">
            <button
              type="button"
              disabled={busy || !selected.length || reason.trim().length < 5}
              onClick={() => void allocate()}
            >
              Allocate {selected.length} selected Pokémon
            </button>
            {selected.length > 0 && (
              <button
                type="button"
                className="secondary"
                onClick={() => setSelected([])}
              >
                Clear selection
              </button>
            )}
          </div>
          <div className="learnset-list">
            {filtered.map((entry) => {
              const checked = selected.includes(entry.speciesId);
              return (
                <label className="learnset-row" key={entry.speciesId}>
                  <div className="actions">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, entry.speciesId]
                            : selected.filter((x) => x !== entry.speciesId),
                        )
                      }
                    />
                    <img
                      src={`/sprites/${entry.speciesId}.png`}
                      alt={entry.species.name}
                      width={36}
                      height={36}
                      loading="lazy"
                      style={{ imageRendering: "pixelated" }}
                    />
                    <div>
                      <strong>
                        #{entry.species.num} {entry.species.name}
                      </strong>
                      <div className="fine">
                        Category: {entry.gymCategory} · Types:{" "}
                        {entry.species.types.join(" / ")} · Gen{" "}
                        {entry.species.gen} · {entry.rarity}
                      </div>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <h3>Allocation history</h3>
          {data.history.map((h) => (
            <div className="list-row" key={h.id}>
              <strong>
                {h.action} · {h.speciesId}
              </strong>
              <span>{h.reason}</span>
              <small>
                {new Date(h.createdAt).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                })}
              </small>
            </div>
          ))}
        </>
      )}
    </section>
  );
}


type AdminMetrics = {
  runtime: {
    uptimeSeconds: number;
    totalRequests: number;
    rateLimited: number;
    idempotentReplays: number;
    latencyMs: { p50: number; p95: number; p99: number };
    cache: { hits: number; misses: number; hitRate: number };
    eventLoopLagMs: { mean: number; p95: number; p99: number };
    memoryMb: { rss: number; heapUsed: number; heapTotal: number };
    errors5xx?: number;
    errorRate5xx?: number;
  };
  apiReady?: boolean;
  battleWorker?: {
    reachable: boolean;
    ready: boolean;
    recovering: boolean;
    active?: number;
    sockets?: number;
    recovered?: number;
    processedActions?: number;
    eventLoopLagP95Ms?: number;
    rssMb?: number;
    uptimeSeconds?: number;
  };
  database: {
    total: number;
    instanceTotal?: number;
    maxConnections?: number;
    utilizationPct?: number;
    active: number;
    idle: number;
    waiting: number;
  };
  battles: { active: number; queued: number };
  caches: { learnsets: number; sharedResponses: number };
  tunnel?: {
    mode?: string;
    site?: string;
    api?: string;
    battle?: string;
    startedAt?: string;
  } | null;
  backups?: {
    lastBackup: { file: string; at: string; sizeBytes: number } | null;
    lastRecoveryTest: { at: string; ok: boolean; details?: string } | null;
  };
  warnings?: string[];
};

function LiveMetrics() {
  const [m, setM] = useState<AdminMetrics | null>(null);
  const [err, setErr] = useState("");
  const refresh = () =>
    api<AdminMetrics>("admin/metrics")
      .then((d) => {
        setM(d);
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh();
    }, 5000);
    return () => clearInterval(t);
  }, []);

  if (err) return <p role="alert">{err}</p>;
  if (!m) return <p className="fine">Loading infrastructure telemetry…</p>;
  const bw = m.battleWorker;
  const maxConn = m.database.maxConnections ?? 100;
  const instTotal = m.database.instanceTotal ?? m.database.total;
  return (
    <div style={{ marginTop: 12, marginBottom: 16 }}>
      {m.warnings && m.warnings.length > 0 && (
        <div
          role="alert"
          className="panel"
          style={{
            marginBottom: 12,
            borderColor: "#d97706",
            background: "rgba(217, 119, 6, 0.12)",
          }}
        >
          <strong>Infrastructure Warnings</strong>
          <ul style={{ margin: "6px 0 0 18px" }}>
            {m.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="capture-grid">
        <div className="panel capture-card">
          <span className="eyebrow">API PROCESS ({m.apiReady ? "READY" : "DOWN"})</span>
          <strong>p95: {m.runtime.latencyMs.p95} ms</strong>
          <span className="fine">
            p50: {m.runtime.latencyMs.p50} ms · p99: {m.runtime.latencyMs.p99} ms ·{" "}
            {m.runtime.totalRequests} reqs · 5xx: {m.runtime.errors5xx ?? 0} (
            {m.runtime.errorRate5xx ?? 0}%)
          </span>
          <span className="fine">
            EL lag p95: {m.runtime.eventLoopLagMs.p95} ms · RSS:{" "}
            {m.runtime.memoryMb.rss} MB
          </span>
        </div>
        <div className="panel capture-card">
          <span className="eyebrow">
            BATTLE WORKER ({bw?.ready ? "READY" : bw?.recovering ? "RECOVERING" : "OFFLINE"})
          </span>
          <strong>
            {bw?.reachable
              ? `${bw.active ?? 0} rooms · ${bw.sockets ?? 0} sockets`
              : "Unreachable"}
          </strong>
          <span className="fine">
            DB active: {m.battles.active} · queued: {m.battles.queued} · recovered:{" "}
            {bw?.recovered ?? 0}
          </span>
          <span className="fine">
            EL lag p95: {bw?.eventLoopLagP95Ms ?? "—"} ms · RSS:{" "}
            {bw?.rssMb ?? "—"} MB · actions: {bw?.processedActions ?? 0}
          </span>
        </div>
        <div className="panel capture-card">
          <span className="eyebrow">POSTGRESQL GLOBAL BUDGET</span>
          <strong>
            {instTotal} / {maxConn} ({m.database.utilizationPct ?? 0}%)
          </strong>
          <span className="fine">
            App DB: {m.database.total} ({m.database.active} active ·{" "}
            {m.database.idle} idle · {m.database.waiting} waiting)
          </span>
        </div>
        <div className="panel capture-card">
          <span className="eyebrow">CACHES, TUNNEL &amp; BACKUPS</span>
          <strong>
            Cache hit: {Math.round(m.runtime.cache.hitRate * 100)}% · Replays:{" "}
            {m.runtime.idempotentReplays} · 429s: {m.runtime.rateLimited}
          </strong>
          <span className="fine">
            Tunnel:{" "}
            {m.tunnel?.api
              ? `${m.tunnel.mode ?? "active"} (${m.tunnel.api.replace("https://", "")})`
              : "Local only"}
          </span>
          <span className="fine">
            Backup:{" "}
            {m.backups?.lastBackup
              ? `${new Date(m.backups.lastBackup.at).toLocaleString()} (${Math.round(m.backups.lastBackup.sizeBytes / 1024)} KB)`
              : "None"}{" "}
            · Restore test:{" "}
            {m.backups?.lastRecoveryTest
              ? `${m.backups.lastRecoveryTest.ok ? "PASS" : "FAIL"} (${new Date(m.backups.lastRecoveryTest.at).toLocaleDateString()})`
              : "Not recorded"}
          </span>
        </div>
      </div>
    </div>
  );
}

type LeaderReadiness = {
  id: string;
  name: string;
  email: string;
  collectionSize: number;
  ready: boolean;
  difficulties: Record<
    "EASY" | "MEDIUM" | "HARD",
    { configured: boolean; count: number; valid: boolean }
  >;
};

type GymReadinessData = {
  totalGyms: number;
  totalAssignedLeaders: number;
  readyLeaders: number;
  availableLeaderAccounts: number;
  eventReady: boolean;
  outstanding: string[];
  gyms: {
    id: string;
    name: string;
    type: string;
    badgeName: string;
    available: boolean;
    ready: boolean;
    issues: string[];
    primaryLeader: LeaderReadiness | null;
    coLeader: LeaderReadiness | null;
  }[];
};

function GymReadinessPanel() {
  const [r, setR] = useState<GymReadinessData | null>(null);
  const refresh = () => api<GymReadinessData>("admin/gym-readiness").then(setR).catch(() => {});
  useEffect(() => {
    void refresh();
  }, []);
  if (!r) return null;
  const renderSlot = (label: string, l: LeaderReadiness | null) => {
    if (!l) return <span className="fine">{label}: Unassigned</span>;
    const d = l.difficulties;
    return (
      <span className="fine">
        {label}: <strong>{l.name}</strong> ({l.collectionSize} Pokémon · E:{d.EASY.valid ? "✓" : `${d.EASY.count}`} / M:{d.MEDIUM.valid ? "✓" : `${d.MEDIUM.count}`} / H:{d.HARD.valid ? "✓" : `${d.HARD.count}`})
      </span>
    );
  };
  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h3>
          Event Gym Readiness ({r.totalGyms} gyms · {r.readyLeaders}/{r.totalAssignedLeaders} leaders ready · {r.availableLeaderAccounts} leader accounts)
        </h3>
        <button type="button" className="secondary" onClick={refresh}>Refresh</button>
      </div>
      {r.outstanding.length > 0 && (
        <ul style={{ margin: "6px 0 10px 18px" }}>
          {r.outstanding.map((o) => <li key={o}>{o}</li>)}
        </ul>
      )}
      {r.gyms.length > 0 && (
        <div className="capture-grid">
          {r.gyms.map((g) => (
            <div key={g.id} className="panel capture-card">
              <span className="eyebrow">{g.type.toUpperCase()} · {g.ready ? "READY" : "INCOMPLETE"}</span>
              <strong>{g.name}</strong>
              {renderSlot("Leader 1", g.primaryLeader)}
              {renderSlot("Leader 2", g.coLeader)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
