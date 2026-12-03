"use client";
import { useEffect, useRef, useState } from "react";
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
  const ws = useRef<WebSocket | null>(null);
  const [connection, setConnection] = useState("Connecting");
  const [error, setError] = useState("");
  const [request, setRequest] = useState<Request | null>(null);
  const [events, setEvents] = useState<string[]>([]);
  const seen = useRef(new Set<number>());
  const [tera, setTera] = useState(false);
  const [order, setOrder] = useState("");
  const [ended, setEnded] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [combatants, setCombatants] = useState<
    Record<string, { name: string; hp: string }>
  >({});
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let disposed = false;
    let finished = false;
    let retry: ReturnType<typeof setTimeout>;
    function consume(event: { id: number; data: string }) {
      if (seen.current.has(event.id)) return;
      seen.current.add(event.id);
      const lines = event.data.split("\n");
      for (const line of lines) {
        if (line.startsWith("|request|")) {
          const r = JSON.parse(line.slice(9)) as Request;
          setRequest(r);
          setTera(false);
          if (r.teamPreview)
            setOrder(r.side?.pokemon.map((_, i) => i + 1).join("") || "1");
        }
        const p = line.split("|");
        if (p[1] === "switch" || p[1] === "drag")
          setCombatants((c) => ({
            ...c,
            [p[2].slice(0, 2)]: { name: p[3].split(",")[0], hp: p[4] },
          }));
        if (["-damage", "-heal"].includes(p[1]))
          setCombatants((c) => ({
            ...c,
            [p[2].slice(0, 2)]: { ...c[p[2].slice(0, 2)], hp: p[3] },
          }));
      }
      setEvents((e) =>
        [...e, ...lines.filter((l) => l && !l.startsWith("|request|"))].slice(
          -250,
        ),
      );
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
        const socket = new WebSocket(auth.url);
        ws.current = socket;
        socket.onopen = () => {
          setConnection("Connected");
          socket.send(JSON.stringify({ type: "auth", token: auth.token }));
        };
        socket.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.deadline) setDeadline(msg.deadline);
          if (msg.type === "event") consume(msg);
          if (msg.type === "replay") {
            for (const event of msg.events) consume(event);
            if (msg.waiting) setRequest((r) => (r ? { ...r, wait: true } : r));
          }
          if (msg.type === "accepted")
            setRequest((r) =>
              r && r.rqid === msg.rqid ? { ...r, wait: true } : r,
            );
          if (msg.type === "error") setError(msg.message);
          if (msg.type === "ended") {
            finished = true;
            setEnded(true);
            setConnection(msg.status);
          }
        };
        socket.onclose = () => {
          if (disposed || finished) return;
          setConnection("Reconnecting");
          retry = setTimeout(connect, 2000);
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
          <span className="eyebrow">OFFICIAL GYM BATTLE</span>
          <h1>Battle arena</h1>
        </div>
        <span className="pill">
          {connection} · {Math.max(0, Math.ceil((deadline - now) / 1000))}s
        </span>
      </div>
      <div className="battle-field">
        {Object.entries(combatants).map(([slot, p]) => (
          <div className={`fighter ${slot}`} key={slot}>
            <div className="creature">✦</div>
            <h2>{p.name}</h2>
            <progress
              max={Number(p.hp?.split("/")[1]?.split(" ")[0]) || 100}
              value={Number(p.hp?.split("/")[0]) || 0}
            />
            <p>{p.hp}</p>
          </div>
        ))}
        {Object.keys(combatants).length === 0 && (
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
            <label>
              Team order (slot numbers)
              <input
                value={order}
                onChange={(e) => setOrder(e.target.value)}
                maxLength={6}
              />
            </label>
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
