"use client";
import { useEffect, useRef, useState } from "react";
import {BattlePreparation} from "./battle-preparation";
import eventSpecies from "../lib/event-species.json";
import {
  ActiveHpSnapshot,
  CombatantState,
  SideKey,
  applyProtocolLine,
  mergeActiveHpSnapshot,
} from "../lib/battle-hp";

const scenery: Record<string, string> = {
  normal: "route.png", fire: "volcanocave.png", water: "deepsea.png",
  electric: "thunderplains.png", grass: "forest.png", ice: "icecave.png",
  fighting: "gen3-arena.png", poison: "dampcave.png", ground: "desert.png",
  flying: "mountain.png", psychic: "space.jpg", bug: "gen3-forest.png",
  rock: "earthycave.png", ghost: "gen4-cave.png", dragon: "river.png",
  dark: "gen4-indoors.png", steel: "city.png", fairy: "meadow.png",
};

function FighterSprite({name}: {name: string}) {
  const [fallback, setFallback] = useState(false);
  const species = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const primary = eventSpecies.includes(species) ? `/sprites/${species}.png`
    : `https://play.pokemonshowdown.com/sprites/gen5/${species}.png`;
  const src = fallback
    ? `https://play.pokemonshowdown.com/sprites/gen5/${species}.png`
    : primary;
  return (
    <img
      className="battle-sprite"
      src={src}
      alt={name}
      width={96}
      height={96}
      decoding="async"
      style={{ imageRendering: "pixelated" }}
      onError={() => {
        if (!fallback) setFallback(true);
      }}
    />
  );
}

type Request = {
  rqid: number;
  wait?: boolean;
  teamPreview?: boolean;
  forceSwitch?: boolean[];
  active?: {
    moves: { move: string; pp: number; disabled: boolean }[];
    canTerastallize?: string;
    trapped?: boolean;
  }[];
  side?: {
    pokemon: {
      ident: string;
      details: string;
      condition: string;
      active: boolean;
    }[];
  };
};
export function BattleArena({ id }: { id: string }) {
  return <BattlePreparation key={id} id={id}><LiveBattle id={id}/></BattlePreparation>;
}
function LiveBattle({id}:{id:string}){
  const [gymType, setGymType] = useState("");
  const [difficulty, setDifficulty] = useState<string | null>(null);
  const [localSlot, setLocalSlot] = useState<SideKey | null>(null);
  const ws = useRef<WebSocket | null>(null);
  const [connection, setConnection] = useState("Connecting");
  const [error, setError] = useState("");
  const [request, setRequest] = useState<Request | null>(null);
  const [events, setEvents] = useState<string[]>([]);
  const seen = useRef(new Set<number>());
  const lastEventId = useRef(0);
  const reconnectAttempt = useRef(0);
  const [tera, setTera] = useState(false);
  const [order, setOrder] = useState("");
  const [ended, setEnded] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [combatantState, setCombatantState] = useState<CombatantState>({
    lastRevision: 0,
    lastEventId: 0,
  });
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let disposed = false;
    let finished = false;
    let retry: ReturnType<typeof setTimeout>;
    function consume(event: {
      id: number;
      data: string;
      revision?: number;
      activeHp?: ActiveHpSnapshot;
    }) {
      if (seen.current.has(event.id)) return;
      seen.current.add(event.id);
      if (event.id > lastEventId.current) lastEventId.current = event.id;
      const lines = event.data.split("\n");
      for (const line of lines) {
        if (line.startsWith("|request|")) {
          const r = JSON.parse(line.slice(9)) as Request;
          setRequest(r);
          setTera(false);
          if (r.side?.pokemon) {
            for (const p of r.side.pokemon) {
              const sp = p.details.split(",")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
              if (eventSpecies.includes(sp) && typeof window !== "undefined") {
                const img = new Image();
                img.src = `/sprites/${sp}.png`;
              }
            }
          }
          if (r.teamPreview)
            setOrder(r.side?.pokemon.map((_, i) => i + 1).join("") || "1");
        }
      }
      setCombatantState((prev) => {
        let next = prev;
        for (const line of lines) {
          next = applyProtocolLine(next, line, {
            eventId: event.id,
            revision: event.revision,
          });
        }
        if (event.activeHp) {
          next = mergeActiveHpSnapshot(next, event.activeHp);
        }
        return next;
      });
      setEvents((e) =>
        [...e, ...lines.filter((l) => l && !l.startsWith("|request|"))].slice(
          -250,
        ),
      );
    }
    // Older Mac hosts expose the gym through battle history and the gym directory.
    async function resolveScenery(type?: string) {
      if (type) { if (!disposed) setGymType(type); return; }
      const [history, gyms] = await Promise.all(["/api/battles", "/api/gyms"].map(async url => {
        const r = await fetch(url);
        return r.ok ? r.json() : [];
      }));
      const name = history.find((b: {id:string})=>b.id === id)?.gym?.name;
      const matches = gyms.filter((g:{name:string})=>g.name === name);
      if (!disposed && matches.length === 1) setGymType(matches[0].type);
    }
    async function connect() {
      try {
        const response = await fetch(`/api/battles/${id}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const auth = await response.json();
        if (!response.ok) {
          const statusResponse = await fetch(`/api/battles/${id}`);
          const status = await statusResponse.json();
          if (
            statusResponse.ok &&
            ["FINISHED", "CANCELLED"].includes(status.status)
          ) {
            void resolveScenery(status.gymType).catch(()=>{});
            if (status.difficulty) setDifficulty(status.difficulty);
            const historyResponse = await fetch(`/api/battles/${id}/events`);
            if (historyResponse.ok)
              for (const event of await historyResponse.json()) consume(event);
            finished = true;
            setEnded(true);
            setConnection(status.status);
            return;
          }
          throw new Error(auth.error);
        }
        if (disposed) return;
        void resolveScenery(auth.gymType).catch(()=>{});
        if (auth.difficulty) setDifficulty(auth.difficulty);
        if (auth.slot === "p1" || auth.slot === "p2") setLocalSlot(auth.slot);
        const socket = new WebSocket(auth.url);
        ws.current = socket;
        socket.onopen = () => {
          reconnectAttempt.current = 0;
          setError("");
          setConnection("Connected");
          socket.send(
            JSON.stringify({
              type: "auth",
              token: auth.token,
              lastEventId: lastEventId.current,
            }),
          );
        };
        socket.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.deadline) setDeadline(msg.deadline);
          if (msg.type === "event") consume(msg);
          if (msg.type === "replay") {
            if (msg.slot === "p1" || msg.slot === "p2") setLocalSlot(msg.slot);
            for (const event of msg.events) consume(event);
            if (msg.activeHp) {
              setCombatantState((prev) =>
                mergeActiveHpSnapshot(prev, msg.activeHp as ActiveHpSnapshot),
              );
            }
            if (msg.waiting) setRequest((r) => (r ? { ...r, wait: true } : r));
          }
          if (msg.type === "accepted")
            setRequest((r) =>
              r && r.rqid === msg.rqid ? { ...r, wait: true } : r,
            );
          if (msg.type === "reconnecting") {
            setConnection("Reconnecting");
            setError(msg.message || "Battle server restarting. Reconnecting…");
          }
          if (msg.type === "error") setError(msg.message);
          if (msg.type === "ended") {
            finished = true;
            setEnded(true);
            setConnection(msg.status);
          }
        };
        socket.onclose = () => {
          if (disposed || finished) return;
          const attempt = reconnectAttempt.current++;
          const backoffMs = Math.min(15000, 1000 * Math.pow(2, attempt)) + Math.floor(Math.random() * 500);
          setConnection("Reconnecting");
          // Bounded HTTP fallback to refresh committed events if WebSocket is degraded
          if (attempt >= 2) {
            void fetch(`/api/battles/${id}/events`)
              .then((r) => (r.ok ? r.json() : []))
              .then((evs: { id: number; data: string }[]) => {
                if (!disposed) for (const ev of evs) consume(ev);
              })
              .catch(() => {});
          }
          retry = setTimeout(connect, backoffMs);
        };
        socket.onerror = () =>
          setError("Connection interrupted. Reconnecting automatically.");
      } catch (e) {
        setError((e as Error).message);
        setConnection("Unavailable");
      }
    }
    void connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      ws.current?.close();
    };
  }, [id]);
  function choice(value: string) {
    setError("");
    ws.current?.send(
      JSON.stringify({ type: "choice", choice: value, rqid: request?.rqid }),
    );
  }
  return (
    <>
      <div className="section-head">
        <div>
          <span className="eyebrow">
            OFFICIAL GYM BATTLE{difficulty ? ` · ${difficulty} DIFFICULTY` : ""}
          </span>
          <h1>Battle arena</h1>
        </div>
        <span className="pill">
          {connection} · {Math.max(0, Math.ceil((deadline - now) / 1000))}s
        </span>
      </div>
      <div className="battle-field" style={{backgroundImage: `url(/arenas/${scenery[gymType.trim().toLowerCase()] || "route.png"})`}}>
        {(["p1", "p2"] as SideKey[])
          .map((slot) => combatantState[slot])
          .filter((p): p is NonNullable<typeof p> => Boolean(p))
          .map((p) => {
            const isOwn = localSlot ? p.side === localSlot : p.side === "p1";
            return (
              <div
                className={`fighter ${p.side} ${p.fainted ? "fainted" : ""}`}
                data-side={p.side}
                data-hp={`${p.currentHp}/${p.maxHp}`}
                key={p.side}
                style={p.fainted ? { opacity: 0.55, filter: "grayscale(0.8)" } : undefined}
              >
                {p.name && <FighterSprite name={p.name} />}
                <div className="battle-vitals">
                  <h2>
                    {p.name}
                    <small style={{ marginLeft: 6, fontSize: 11, opacity: 0.7 }}>
                      {isOwn ? "(You)" : "(Opponent)"}
                    </small>
                  </h2>
                  <progress max={p.maxHp} value={p.currentHp} />
                  <p>
                    {p.currentHp}/{p.maxHp}
                    {p.fainted
                      ? " · FNT"
                      : p.status
                        ? ` · ${p.status.toUpperCase()}`
                        : ""}
                  </p>
                </div>
              </div>
            );
          })}
        {!combatantState.p1 && !combatantState.p2 && (
          <p>Teams are ready. Choose your starting order.</p>
        )}
      </div>
      <section className="panel">
        <h2>
          {ended
            ? "Battle complete"
            : request?.wait
              ? "Waiting for your opponent…"
              : "Your move, trainer"}
        </h2>
        {!ended && request?.teamPreview && (
          <div className="actions">
            {order.split("").map((n,i)=>{
              const species=request.side?.pokemon[Number(n)-1]?.details.split(",")[0]||"";
              return <button className="secondary" key={n} disabled={!i} onClick={()=>setOrder(n+order.replace(n,""))}><FighterSprite name={species}/>{species} · {i===0?"Lead":"Make lead"}</button>;
            })}
            <button onClick={() => choice(`team ${order}`)}>
              Confirm order
            </button>
          </div>
        )}
        {!ended && !request?.wait && !request?.teamPreview && (
          <>
            <div className="move-grid">
              {request?.active?.[0]?.moves.map((m, i) => (
                <button
                  className="secondary"
                  key={i}
                  disabled={m.disabled || m.pp === 0}
                  onClick={() =>
                    choice(`move ${i + 1}${tera ? " terastallize" : ""}`)
                  }
                >
                  {m.move}
                  <small>{m.pp} PP</small>
                </button>
              ))}
            </div>
            {request?.active?.[0]?.canTerastallize && (
              <label className="inline">
                <input
                  type="checkbox"
                  checked={tera}
                  onChange={(e) => setTera(e.target.checked)}
                />
                Terastallize ({request.active[0].canTerastallize})
              </label>
            )}
            <div className="actions">
              {request?.side?.pokemon.map((p, i) => (
                <button
                  className="quiet"
                  key={p.ident}
                  disabled={
                    p.active ||
                    p.condition.includes("fnt") ||
                    request.active?.[0]?.trapped
                  }
                  onClick={() => choice(`switch ${i + 1}`)}
                >
                  Switch: {p.details.split(",")[0]}
                </button>
              ))}
            </div>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!ended && (
          <button
            className="quiet"
            onClick={() => {
              if (confirm("Forfeit this battle? Your opponent will win."))
                ws.current?.send(JSON.stringify({ type: "forfeit" }));
            }}
          >
            Forfeit battle
          </button>
        )}
      </section>
      <details className="panel" open>
        <summary>Battle log</summary>
        <div className="battle-log">
          {events.map((e, i) => (
            <div key={i}>{e.split("|").filter(Boolean).join(" · ")}</div>
          ))}
        </div>
      </details>
    </>
  );
}
