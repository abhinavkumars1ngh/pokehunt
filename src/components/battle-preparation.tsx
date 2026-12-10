"use client";
import { useEffect, useRef, useState } from "react";
type Pick = {
  id: string;
  name: string;
  species: string;
  types: string[];
  moves: string[];
  ability: string;
  nature: string;
  stats: Record<string, number>;
};
type State = {
  status: string;
  ready: boolean;
  opponentReady: boolean;
  official: boolean;
  difficulty: string;
  presets: { difficulty: string; ids: string[] }[];
  options: Pick[];
  ids: string[];
  max: number;
};
function Sprite({ p }: { p: Pick }) {
  return (
    <img
      width="64"
      height="64"
      alt={p.name}
      src={`/sprites/${p.species}.png`}
      onError={(e) => {
        e.currentTarget.onerror = null;
        const fallback = `https://play.pokemonshowdown.com/sprites/gen5/${p.species}.png`;
        if (e.currentTarget.src !== fallback) e.currentTarget.src = fallback;
      }}
    />
  );
}
export function BattlePreparation({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}) {
  const [data, set] = useState<State | null>(null),
    [error, err] = useState(""),
    [busy, lock] = useState(false),
    [filter, search] = useState("");
  const revision = useRef(0),
    saving = useRef(false);
  const path = "/api/battles/" + id + "/prepare";
  const finished = !!data && data.status !== "PREPARING";
  useEffect(() => {
    if (finished) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      const current = revision.current;
      try {
        const r = await fetch(path, { cache: "no-store" });
        const d = await r.json();
        if (!r.ok) throw Error(d.error);
        if (live && !saving.current && current === revision.current) {
          set(d);
          err("");
        }
      } catch (e) {
        if (live) err((e as Error).message);
      }
      if (live) timer = setTimeout(load, 3500);
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path, finished]);
  async function save(
    ids: string[],
    difficulty = data?.difficulty,
    confirm = false,
  ) {
    if (saving.current) return;
    saving.current = true;
    revision.current++;
    lock(true);
    try {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, difficulty, confirm }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      set(d);
      err("");
    } catch (e) {
      err((e as Error).message);
    } finally {
      revision.current++;
      saving.current = false;
      lock(false);
    }
  }
  async function cancel() {
    if (!window.confirm("Cancel this battle before it starts?")) return;
    try {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancel: true }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      set(d);
    } catch (e) {
      err((e as Error).message);
    }
  }
  if (data?.status === "CANCELLED")
    return (
      <p role="status">
        Battle cancelled. <a href="/gyms">Return to gyms</a>
      </p>
    );
  if (finished) return <>{children}</>;
  if (!data)
    return (
      <p role="status">
        {error || "Loading battle preparation…"}{" "}
        {error && <button onClick={cancel}>Cancel preparation</button>}
      </p>
    );
  const selected = data.ids
    .map((k) => data.options.find((p) => p.id === k))
    .filter((p): p is Pick => !!p);
  return (
    <section className="battle-preparation">
      <h1>Prepare your team</h1>
      <p role="status">
        {data.opponentReady ? "Opponent ready" : "Opponent is preparing"} ·{" "}
        {data.ready ? "Your team is locked" : "Choose your lineup"}
      </p>
      <fieldset disabled={busy || data.ready} className="panel">
        {data.official && (
          <div className="prep-presets">
            {data.presets.map((p) => (
              <button
                key={p.difficulty}
                aria-pressed={data.difficulty === p.difficulty}
                className={data.difficulty === p.difficulty ? "" : "secondary"}
                onClick={() => save(p.ids, p.difficulty)}
              >
                <strong>
                  {p.difficulty} {data.difficulty === p.difficulty && "✓"}
                </strong>
                {p.ids.map((id) => {
                  const o = data.options.find((x) => x.id === id)!;
                  return (
                    <span className="prep-species" key={id}>
                      <Sprite p={o} />
                      <span>
                        {o.name}
                        <small>{o.types.join(" / ")}</small>
                      </span>
                    </span>
                  );
                })}
              </button>
            ))}
          </div>
        )}
        <h2>Battle order</h2>
        {selected.map((p, i) => (
          <div className="list-row" key={p.id}>
            <Sprite p={p} />
            <div>
              <strong>
                {i === 0 ? "Lead · " : i + 1 + ". "}
                {p.name}
              </strong>
              <small>
                {p.types.join(" / ")} · {p.ability}
              </small>
              <details>
                <summary>Moves and stats</summary>
                {p.moves.join(" · ")}
                <p>
                  {Object.entries(p.stats)
                    .map(([k, v]) => k + " " + v)
                    .join(" · ")}{" "}
                  · {p.nature}
                </p>
              </details>
            </div>
            {i > 0 && (
              <button
                className="secondary"
                onClick={() => {
                  const ids = selected.map((x) => x.id);
                  [ids[i], ids[i - 1]] = [ids[i - 1], ids[i]];
                  void save(ids);
                }}
              >
                Move up
              </button>
            )}
            {!data.official && (
              <button
                className="secondary"
                onClick={() =>
                  save(selected.filter((x) => x.id !== p.id).map((x) => x.id))
                }
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {!data.official && (
          <>
            <label>
              Filter by Pokémon or type
              <input value={filter} onChange={(e) => search(e.target.value)} />
            </label>
            <div className="capture-grid">
              {data.options
                .filter((p) =>
                  (p.name + " " + p.types.join(" "))
                    .toLowerCase()
                    .includes(filter.toLowerCase()),
                )
                .map((p) => (
                  <button
                    key={p.id}
                    className="secondary"
                    disabled={
                      data.ids.includes(p.id) || selected.length >= data.max
                    }
                    onClick={() => save([...selected.map((x) => x.id), p.id])}
                  >
                    <Sprite p={p} />
                    {p.name} · {p.types.join("/")}
                  </button>
                ))}
            </div>
          </>
        )}
        {!data.options.length && <p>No eligible Pokémon are available.</p>}
        <button
          disabled={!selected.length}
          onClick={() =>
            save(
              selected.map((p) => p.id),
              data.difficulty,
              true,
            )
          }
        >
          Confirm team and ready
        </button>
      </fieldset>
      <button className="quiet" disabled={busy} onClick={cancel}>
        Cancel preparation
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
