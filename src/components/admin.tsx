"use client";
import { useEffect, useState } from "react";
import { api } from "./hunt-app";
type Overview = {
  event: {
    phase: string;
    paused: boolean;
    huntingOverlap: boolean;
    announcement: string;
    minTeam: number;
    maxTeam: number;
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
  const [roster, setRoster] = useState("pikachu");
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
        {["encounters", "event", "people", "gyms", "monitor", "audit"].map(
          (t) => (
            <button
              className={tab === t ? "" : "secondary"}
              key={t}
              onClick={() => setTab(t)}
            >
              {t}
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
      <p role="status">{message}</p>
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
                  <button disabled={busy || reason.length < 5 || data.encounters.length >= 6}>
                    {data.encounters.length >= 6 ? "Six stations already issued" : "Generate random station code"}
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
                    {["TRAINER", "GYM_LEADER", "ADMIN"].map((r) => (
                      <option key={r}>{r}</option>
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
                </div>
              ))}
            </section>
          )}
          {tab === "gyms" && (
            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate(
                  gymEdit ? `admin/gyms/${gymEdit}` : "admin/gyms",
                  gymEdit ? "PATCH" : "POST",
                  {
                    name: gymName,
                    type: gymType,
                    description: `The ${gymType} challenge awaits.`,
                    badgeName: `${gymName} Badge`,
                    leaderId: leader || null,
                    roster: roster
                      .split(",")
                      .map((s) => s.trim().toLowerCase())
                      .filter(Boolean),
                  },
                );
              }}
            >
              <h2>{gymEdit ? "Edit gym" : "Create a gym"}</h2>
              <label>
                Choose gym
                <select
                  value={gymEdit}
                  onChange={(e) => {
                    setGymEdit(e.target.value);
                    const g = data.gyms.find((g) => g.id === e.target.value);
                    setGymName(g?.name || "");
                    setGymType(g?.type || "Electric");
                    setLeader(g?.leaderId || "");
                    setRoster(g?.roster.join(",") || "pikachu");
                  }}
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
                  required
                  value={gymName}
                  onChange={(e) => setGymName(e.target.value)}
                />
              </label>
              <label>
                Type theme
                <input
                  required
                  value={gymType}
                  onChange={(e) => setGymType(e.target.value)}
                />
              </label>
              <label>
                Gym Leader
                <select
                  value={leader}
                  onChange={(e) => setLeader(e.target.value)}
                >
                  <option value="">Assign later</option>
                  {data.users
                    .filter((u) => u.role === "GYM_LEADER")
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Approved species IDs (comma-separated)
                <input
                  required
                  value={roster}
                  onChange={(e) => setRoster(e.target.value)}
                />
              </label>
              <button disabled={busy}>
                {gymEdit ? "Save gym" : "Create gym"}
              </button>
              <h3>Published gyms</h3>
              {data.gyms.map((g) => (
                <p key={g.id}>{g.name}</p>
              ))}
            </form>
          )}
          {tab === "monitor" && (
            <section className="panel">
              <h2>Battle monitor</h2>
              <button
                className="secondary"
                onClick={() => load().catch((e) => setMessage(e.message))}
              >
                Refresh
              </button>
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
