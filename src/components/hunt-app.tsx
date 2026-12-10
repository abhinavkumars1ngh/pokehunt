"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { signIn, signOut } from "next-auth/react";
import {
  ArrowUpRight,
  ArrowRight,
  ScanLine,
  BookOpen,
  House,
  Users,
  Swords,
  Trophy,
  MapPin,
  Shield,
  LogOut,
  Sun,
  Moon,
  Plus,
  Check,
  Compass,
} from "lucide-react";
import { Scanner } from "./scanner";
import { BattleArena } from "./battle-arena";
import { Admin } from "./admin";
import { LeaderDashboard } from "./leader-dashboard";
import { OfficialBadgeCase, OfficialBadgeIcon, type OfficialBadgeItem } from "./official-badge";
import {
  MovesetEditor,
  type EventRulesSummary,
  type MatchupSummary,
} from "./moveset-editor";
export async function api<T = unknown>(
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
import eventSpecies from "../lib/event-species.json";
type Species = {
  id: string;
  num: number;
  name: string;
  types: string[];
  gen: number;
  stats: Record<string, number>;
  abilities: string[];
  reference: string;
};
type Capture = {
  id: string;
  species: Species;
  createdAt: string;
  moves?: string[];
  effectiveMoves?: string[];
  ability?: string | null;
  movesetVersion?: number;
  matchup?: MatchupSummary;
};
type Event = {
  phase: string;
  paused: boolean;
  huntingOverlap: boolean;
  announcement: string;
  name: string;
};
type Profile = {
  user: { id: string; name: string; email: string; role: string };
  event: Event;
  captureCount: number;
  points: number;
  badges: {
    id: string;
    gym: { name: string; badgeName: string; type: string; category?: string; officialCode?: string | null };
  }[];
  officialBadgeCount?: number;
  officialBadgesTotal?: number;
  officialBadgeCatalog?: OfficialBadgeItem[];
};
type Pool = { species: Species; rarity: string };
type Team = {
  id: string;
  name: string;
  active: boolean;
  members: { captureId: string; capture: Capture; set: { moves: string[] } }[];
};
type Gym = {
  id: string;
  category?: "OFFICIAL_GYM" | "TEAM_ROCKET" | "LEGACY";
  officialCode?: string | null;
  name: string;
  type: string;
  description: string;
  available: boolean;
  badgeName: string;
  badgeMeta?: OfficialBadgeItem | null;
  openSlots?: number;
  totalSlots?: number;
  availabilityLabel?: string;
  reward: number;
};
const typeColor: Record<string, string> = {
  Grass: "#7f9970",
  Fire: "#d8885f",
  Water: "#7fa8b8",
  Electric: "#c8ad4f",
  Ghost: "#9c8da9",
  Dragon: "#8b9db4",
  Normal: "#a8a18e",
  Fighting: "#b88772",
  Psychic: "#be8f9a",
};
export function Creature({
  species,
  mystery = false,
}: {
  species?: Species;
  mystery?: boolean;
}) {
  const [failed, setFailed] = useState("");
  const [archiveFailed, setArchiveFailed] = useState("");
  if (species && !mystery && species.num > 0 && failed !== species.id) {
    const filename = "Spr_5b_" + String(species.num).padStart(3, "0") + ".png";
    const bundled = eventSpecies.includes(species.id);
    const archive = !bundled && species.num <= 649 && archiveFailed !== species.id;
    return <div className="creature-art"><img
      alt={species.name}
      width={192} height={192}
      loading="lazy"
      decoding="async"
      style={{ display: "block", width: "100%", height: "auto", imageRendering: "pixelated" }}
      src={archive ? "https://archives.bulbagarden.net/wiki/Special:Redirect/file/" + filename
        : bundled ? "/sprites/" + species.id + ".png"
        : "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/" + species.num + ".png"}
      onError={() => archive ? setArchiveFailed(species.id) : setFailed(species.id)}
    /></div>;
  }
  return (
    <div
      className={`creature-art ${mystery ? "mystery" : ""}`}
      style={
        {
          "--creature-color":
            typeColor[species?.types[0] || "Normal"] || "#9ca995",
        } as React.CSSProperties
      }
    >
      <svg
        viewBox="0 0 180 150"
        aria-label={
          mystery ? "Undiscovered Pokémon" : "Original encounter emblem"
        }
        role="img"
      >
        <ellipse
          cx="90"
          cy="133"
          rx="48"
          ry="8"
          fill="currentColor"
          opacity=".13"
        />
        <path
          d="M49 60 43 20 73 44Q91 34 108 44L138 20 132 64Q151 86 137 112Q121 137 88 132Q48 134 39 106Q30 81 49 60"
          fill="currentColor"
        />
        <path
          d="M58 76q11-12 22 0M103 76q11-12 22 0"
          stroke="#fff"
          strokeWidth="5"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="m85 91 7 6 7-6"
          fill="none"
          stroke="#fff"
          strokeWidth="4"
          strokeLinecap="round"
        />
        {mystery && (
          <text x="90" y="95" textAnchor="middle" fill="white" fontSize="44">
            ?
          </text>
        )}
      </svg>
    </div>
  );
}
export function HuntApp() {
  const path = usePathname();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [event, setEvent] = useState<Event | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [dark, setDark] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setProfile(await api<Profile>("me"));
    } catch {
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if ("serviceWorker" in navigator)
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    void refresh();
    api<{ event: Event; googleConfigured: boolean }>("public")
      .then((d) => {
        setEvent(d.event);
        setConfigured(d.googleConfigured);
      })
      .catch(() =>
        setError("Cannot reach the event server. Please try again."),
      );
    const theme = localStorage.getItem("pokehunt-theme") === "dark";
    setDark(theme);
    document.documentElement.dataset.theme = theme ? "dark" : "light";
  }, [refresh]);
  function theme() {
    setDark(!dark);
    localStorage.setItem("pokehunt-theme", !dark ? "dark" : "light");
    document.documentElement.dataset.theme = !dark ? "dark" : "light";
  }
  const nav = [
    { href: "/", label: "Home", Icon: House },
    { href: "/pokedex", label: "Pokédex", Icon: BookOpen },
    { href: "/scan", label: "Scan", Icon: ScanLine },
    { href: "/team", label: "Team", Icon: Users },
    { href: "/gyms", label: "Gyms", Icon: Swords },
  ];
  const publicRoute = ["/", "/login", "/rules", "/privacy", "/help"].includes(
    path,
  );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link href="/" className="brand">
          <span className="brand-ball" />
          poké<span>hunt</span>
          <i>™</i>
        </Link>
        <div className="campus-tag">
          VIT CAMPUS EDITION <span>01</span>
        </div>
        <nav>
          {nav.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              className={path === href ? "active" : ""}
            >
              <Icon size={19} />
              {label}
              {href === "/scan" && <span className="nav-new">GO</span>}
            </Link>
          ))}
          <div className="nav-divider" />
          <Link
            href="/leaderboard"
            className={path === "/leaderboard" ? "active" : ""}
          >
            <Trophy size={19} />
            Leaderboard
          </Link>
          <Link href="/badges">
            <Shield size={19} />
            Badges & progress
          </Link>
          <Link href="/history">
            <Swords size={19} />
            Battle history
          </Link>
          {["GYM_LEADER", "SUB_LEADER", "TEAM_ROCKET_MEMBER"].includes(profile?.user.role || "") && (
            <Link href="/leader">
              <Shield size={19} />
              {profile?.user.role === "SUB_LEADER"
                ? "Sub Leader Desk"
                : profile?.user.role === "TEAM_ROCKET_MEMBER"
                  ? "Team Rocket Desk"
                  : "Gym Leader"}
            </Link>
          )}
          {profile?.user.role === "ADMIN" && (
            <>
              <Link href="/admin">
                <Shield size={19} />
                Event control
              </Link>
              <Link href="/leader">
                <Shield size={19} />
                My gym
              </Link>
            </>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="mini-map">
            <Compass size={28} />
            <strong>
              A little curiosity.
              <br />A big adventure.
            </strong>
            <Link href="/help">
              Field guide <ArrowUpRight size={14} />
            </Link>
          </div>
          <Link href="/profile" className="trainer-chip">
            <span>{profile?.user.name.slice(0, 1) || "?"}</span>
            <div>
              <strong>{profile?.user.name || "Future trainer"}</strong>
              <small>
                {profile?.user.role.replace("_", " ") ||
                  "Your journey starts here"}
              </small>
            </div>
          </Link>
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <div>
            <span className="live-dot" />
            {event?.paused
              ? "EVENT PAUSED"
              : event?.phase?.replace("_", " ") || "CAMPUS ADVENTURE"}
            <span className="topbar-separator">/</span>
            <span className="muted">VIT University</span>
          </div>
          <div className="actions">
            <details className="mobile-menu">
              <summary aria-label="Open trainer menu">Menu</summary>
              <nav>
                <Link href="/profile">Profile</Link>
                <Link href="/leaderboard">Leaderboard</Link>
                <Link href="/badges">Badges</Link>
                <Link href="/history">Battle history</Link>
                {["GYM_LEADER", "SUB_LEADER", "TEAM_ROCKET_MEMBER"].includes(profile?.user.role || "") && (
                  <Link href="/leader">
                    {profile?.user.role === "SUB_LEADER"
                      ? "Sub Leader"
                      : profile?.user.role === "TEAM_ROCKET_MEMBER"
                        ? "Team Rocket"
                        : "Gym Leader"}
                  </Link>
                )}
                {profile?.user.role === "ADMIN" && (
                  <Link href="/admin">Event control</Link>
                )}
                <Link href="/help">Help</Link>
              </nav>
            </details>
            <Link href="/help" className="help-link">
              How to play <ArrowUpRight size={14} />
            </Link>
            <button
              className="icon-button"
              aria-label="Toggle color theme"
              onClick={theme}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            {profile && (
              <button
                className="icon-button"
                aria-label="Sign out"
                onClick={() => signOut({ callbackUrl: "/" })}
              >
                <LogOut size={18} />
              </button>
            )}
          </div>
        </header>
        <main>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {loading ? (
            <div className="loading">
              <span className="brand-ball" />
              Opening your field journal…
            </div>
          ) : !profile && !publicRoute ? (
            <Login configured={configured} callback={path} />
          ) : path === "/login" ? (
            <Login
              configured={configured}
              callback={
                typeof window !== "undefined"
                  ? new URLSearchParams(window.location.search).get(
                      "callbackUrl",
                    ) || "/"
                  : "/"
              }
            />
          ) : path === "/" ? (
            <Home profile={profile} event={event} configured={configured} />
          ) : path === "/scan" ? (
            <>
              <Heading
                eyebrow="FOLLOW YOUR CURIOSITY"
                title="Find your next Pokémon."
                text="A hidden code. A new encounter. A story worth walking for."
              />
              <Scanner />
            </>
          ) : path.startsWith("/catch/") ? (
            <Catch token={path.split("/")[2]} refresh={refresh} />
          ) : path === "/pokedex" ? (
            <Pokedex />
          ) : path.startsWith("/pokemon/") ? (
            <PokemonDetail id={path.split("/")[2]} />
          ) : path === "/team" ? (
            <TeamBuilder />
          ) : path === "/gyms" ? (
            <Gyms />
          ) : path === "/leaderboard" ? (
            <Leaderboard />
          ) : path === "/badges" ? (
            <Badges profile={profile!} />
          ) : path === "/history" ? (
            <History />
          ) : path === "/profile" ? (
            <ProfileSettings profile={profile!} refresh={refresh} />
          ) : path === "/admin" ? (
            profile?.user.role === "ADMIN" ? (
              <Admin />
            ) : (
              <p role="alert">Administrator access required.</p>
            )
          ) : path === "/leader" ? (
            ["ADMIN", "GYM_LEADER", "SUB_LEADER", "TEAM_ROCKET_MEMBER"].includes(profile?.user.role || "") ? (
              <LeaderDashboard />
            ) : (
              <p role="alert">Representative access required.</p>
            )
          ) : path.startsWith("/battle/") ? (
            <BattleArena id={path.split("/")[2]} />
          ) : ["/rules", "/privacy", "/help"].includes(path) ? (
            <Guide page={path} />
          ) : (
            <Heading
              title="Trail not found"
              text="Head back home to continue your adventure."
            />
          )}
        </main>
        <footer>
          <span>POKÉHUNT · MADE FOR THE ADVENTURE</span>
          <div>
            <Link href="/rules">Event rules</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/help">Help</Link>
          </div>
          <p>
            An unofficial fan event. Not affiliated with Nintendo, Game Freak,
            Creatures Inc. or The Pokémon Company.
          </p>
        </footer>
      </div>
      <nav className="bottom-nav">
        {nav.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className={`${path === href ? "active" : ""} ${href === "/scan" ? "scan-tab" : ""}`}
          >
            <Icon size={21} />
            <small>{label}</small>
          </Link>
        ))}
      </nav>
    </div>
  );
}
function Heading({
  eyebrow,
  title,
  text,
}: {
  eyebrow?: string;
  title: string;
  text?: string;
}) {
  return (
    <div className="page-heading">
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <h1>{title}</h1>
      {text && <p>{text}</p>}
    </div>
  );
}
function Login({
  configured,
  callback,
}: {
  configured: boolean | null;
  callback: string;
}) {
  const safe =
    callback.startsWith("/") && !callback.startsWith("//") ? callback : "/";
  return (
    <section className="login-panel panel">
      <span className="brand-ball large" />
      <span className="eyebrow">YOUR TRAINER JOURNEY</span>
      <h1>
        Adventure starts
        <br />
        with you.
      </h1>
      <p>
        Sign in with your verified <strong>@vitstudent.ac.in</strong> Google
        account. Your encounters, team and badges follow you across devices.
      </p>
      <button
        disabled={!configured}
        onClick={() => signIn("google", { callbackUrl: safe })}
      >
        Continue with Google <ArrowRight size={18} />
      </button>
      {configured === false && (
        <p className="notice">
          Google sign-in is awaiting the event organiser’s OAuth configuration.
          No account is created until verified sign-in is available.
        </p>
      )}
      <p className="fine">
        Opened a QR first? Your encounter link is preserved while you sign in.
      </p>
      <Link href="/privacy">Privacy & data use</Link>
    </section>
  );
}
function Home({
  profile,
  event,
  configured,
}: {
  profile: Profile | null;
  event: Event | null;
  configured: boolean | null;
}) {
  return (
    <>
      <div className="section-head greeting">
        <div>
          <span className="eyebrow">A NEW DAY. A NEW DISCOVERY.</span>
          <h1>
            {profile
              ? `Hey, ${profile.user.name.split(" ")[0]}.`
              : "Hello, future trainer."}{" "}
            <span className="wave">✳</span>
          </h1>
          <p>Your next great find might be just around the corner.</p>
        </div>
        <span className="edition-stamp">
          THE CAMPUS
          <br />
          <b>FIELD JOURNAL</b>
          <br />
          VOL. 001
        </span>
      </div>
      <section className="hero">
        <div className="hero-copy">
          <span className="hero-kicker">
            <span className="live-dot" /> EXPLORE. DISCOVER. CATCH.
          </span>
          <h2>
            A whole world.
            <br />
            Right on <em>campus.</em>
          </h2>
          <p>
            Take the scenic route. Follow a hint. Find hidden Pokémon and turn
            familiar places into a new adventure.
          </p>
          {profile ? (
            <Link className="button" href="/scan">
              <ScanLine size={19} />
              Let’s go hunting <ArrowUpRight size={19} />
            </Link>
          ) : (
            <button
              disabled={!configured}
              onClick={() => signIn("google", { callbackUrl: "/" })}
            >
              Begin your adventure <ArrowUpRight size={18} />
            </button>
          )}
          <div className="hero-note">
            <MapPin size={14} /> Your campus is the playground.
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="orbit one" />
          <div className="orbit two" />
          <span className="art-spark a">✦</span>
          <span className="art-spark b">✧</span>
          <span className="art-coordinate">12°58′ N · EXPLORE MORE</span>
          <div className="big-ball">
            <div className="ball-line" />
            <div className="ball-button" />
          </div>
          <div className="floating-label">
            <span className="live-dot" />
            WILD POSSIBILITIES AHEAD
          </div>
          <div className="art-grass">⌁ ⌁ ⌁</div>
        </div>
      </section>
      {!profile && configured === false && (
        <div className="notice">
          The campus event is being set up. University sign-in will open once
          the organiser connects Google OAuth.
        </div>
      )}
      <section className="stats-strip">
        <Stat
          number={String(profile?.captureCount ?? 0).padStart(2, "0")}
          label="Pokémon caught"
          icon={<BookOpen />}
        />
        <Stat
          number={String(profile?.badges.length ?? 0).padStart(2, "0")}
          label="Gym badges"
          icon={<Shield />}
        />
        <Stat
          number={String(profile?.points ?? 0)}
          label="Adventure points"
          icon={<Trophy />}
        />
        <div className="stat event-stat">
          <span className="eyebrow">EVENT STATUS</span>
          <strong>
            {event?.paused
              ? "Paused"
              : event?.phase?.toLowerCase() || "Setting up"}
          </strong>
          <span className="fine">
            {event?.announcement || "Get ready for your next adventure."}
          </span>
        </div>
      </section>
      <div className="section-head">
        <div>
          <span className="eyebrow">MAKE IT YOUR ADVENTURE</span>
          <h2>Where to next?</h2>
        </div>
        <Link className="text-link" href="/help">
          The field guide <ArrowRight size={16} />
        </Link>
      </div>
      <div className="journey-grid">
        <Link href="/pokedex" className="journey-card green">
          <span className="card-index">01 / DISCOVER</span>
          <BookOpen size={38} />
          <h3>A collection of stories.</h3>
          <p>
            Every Pokémon has a place in your field journal. Fill in the blanks.
          </p>
          <span className="text-link">
            Open your Pokédex <ArrowUpRight size={17} />
          </span>
        </Link>
        <Link href="/team" className="journey-card peach">
          <span className="card-index">02 / PREPARE</span>
          <Users size={38} />
          <h3>Find your dream six.</h3>
          <p>
            Bring your discoveries together. Build a team that feels like you.
          </p>
          <span className="text-link">
            Build your team <ArrowUpRight size={17} />
          </span>
        </Link>
        <Link href="/gyms" className="journey-card lilac">
          <span className="card-index">03 / CHALLENGE</span>
          <Swords size={38} />
          <h3>A badge worth earning.</h3>
          <p>Meet the campus Gym Leaders. Put your team to the test.</p>
          <span className="text-link">
            Explore the gyms <ArrowUpRight size={17} />
          </span>
        </Link>
      </div>
      <div className="field-note">
        <Compass size={24} />
        <div>
          <strong>A note from the field</strong>
          <p>
            Look up from your screen. Stay on marked paths, respect classes, and
            never enter restricted areas to find a code.
          </p>
        </div>
        <span>HAPPY HUNTING ↗</span>
      </div>
    </>
  );
}
function Stat({
  number,
  label,
  icon,
}: {
  number: string;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="stat">
      <div className="stat-icon">{icon}</div>
      <strong>{number}</strong>
      <span>{label}</span>
    </div>
  );
}
function Pokedex() {
  const [pool, setPool] = useState<Pool[]>([]);
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [gen, setGen] = useState("");
  const [rarity, setRarity] = useState("");
  const [sort, setSort] = useState("number");
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([api<Pool[]>("pokedex"), api<Capture[]>("collection")])
      .then(([p, c]) => {
        setPool(p);
        setCaptures(c);
      })
      .catch((e) => setError(e.message));
  }, []);
  const owned = new Set(captures.map((c) => c.species.id));
  const rows = pool
    .filter(
      (p) =>
        (!query ||
          p.species.name.toLowerCase().includes(query.toLowerCase())) &&
        (!type || p.species.types.includes(type)) &&
        (!gen || p.species.gen === Number(gen)) &&
        (!rarity || p.rarity === rarity),
    )
    .sort((a, b) =>
      sort === "stats"
        ? Object.values(b.species.stats).reduce((s, n) => s + n, 0) -
          Object.values(a.species.stats).reduce((s, n) => s + n, 0)
        : sort === "recent"
          ? (captures.findIndex((c) => c.species.id === a.species.id) + 1 ||
              9999) -
            (captures.findIndex((c) => c.species.id === b.species.id) + 1 ||
              9999)
          : a.species.num - b.species.num,
    );
  return (
    <>
      <Heading
        eyebrow="YOUR FIELD JOURNAL"
        title="Little discoveries. Big memories."
        text={`${owned.size} of ${pool.length} event Pokémon discovered.`}
      />
      <div className="filters">
        <input
          aria-label="Search Pokémon"
          placeholder="Search your field journal…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Filter by type"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">All types</option>
          {Array.from(new Set(pool.flatMap((p) => p.species.types)))
            .sort()
            .map((t) => (
              <option key={t}>{t}</option>
            ))}
        </select>
        <select
          aria-label="Filter by generation"
          value={gen}
          onChange={(e) => setGen(e.target.value)}
        >
          <option value="">All generations</option>
          {[...new Set(pool.map((p) => p.species.gen))].sort().map((g) => (
            <option key={g} value={g}>
              Gen {g}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by rarity"
          value={rarity}
          onChange={(e) => setRarity(e.target.value)}
        >
          <option value="">All rarities</option>
          <option>COMMON</option>
          <option>RARE</option>
        </select>
        <select
          aria-label="Sort Pokémon"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="number">Pokédex number</option>
          <option value="recent">Recently caught</option>
          <option value="stats">Base stats</option>
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="pokemon-grid">
        {rows.map((p) => (
          <Link
            href={`/pokemon/${p.species.id}`}
            className="pokemon-card"
            key={p.species.id}
          >
            <div className="card-top">
              <span>#{String(p.species.num).padStart(3, "0")}</span>
              {owned.has(p.species.id) ? (
                <span className="caught">
                  <Check size={12} /> CAUGHT
                </span>
              ) : (
                <span>UNDISCOVERED</span>
              )}
            </div>
            <Creature species={p.species} />
            <h3>{p.species.name}</h3>
            <div className="actions">
              {owned.has(p.species.id) ? (
                p.species.types.map((t) => (
                  <span className="type" key={t}>
                    {t}
                  </span>
                ))
              ) : (
                <span className="fine">Keep exploring to discover</span>
              )}
            </div>
          </Link>
        ))}
      </div>
      {!rows.length && (
        <Empty
          title="No entries found"
          text="Try a different search or filter."
        />
      )}
    </>
  );
}
function PokemonDetail({ id }: { id: string }) {
  const [s, setS] = useState<Species | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Species>(`pokemon/${id}`)
      .then(setS)
      .catch((e) => setError(e.message));
  }, [id]);
  return s ? (
    <div className="detail-layout">
      <section className="panel">
        <Creature species={s} />
        <span className="eyebrow">NATIONAL POKÉDEX #{s.num}</span>
        <h1>{s.name}</h1>
        <div className="actions">
          {s.types.map((t) => (
            <span className="type" key={t}>
              {t}
            </span>
          ))}
        </div>
        <p>
          Generation {s.gen} · {s.abilities.join(" / ")}
        </p>
        <a href={s.reference} target="_blank" rel="noreferrer">
          Read the Bulbapedia entry ↗
        </a>
        <p className="fine">
          Reference entry. Viewing this page does not add the Pokémon to your
          collection. Pokémon game sprites via Bulbagarden Archives and PokéAPI.
        </p>
      </section>
      <section className="panel">
        <h2>Base stats</h2>
        {Object.entries(s.stats).map(([k, n]) => (
          <div className="stat-row" key={k}>
            <span>{k.toUpperCase()}</span>
            <progress max={255} value={n} />
            <strong>{n}</strong>
          </div>
        ))}
      </section>
    </div>
  ) : (
    <p role="status">{error || "Loading Pokémon…"}</p>
  );
}
function Catch({
  token,
  refresh,
}: {
  token: string;
  refresh: () => Promise<void>;
}) {
  const [encounter, setEncounter] = useState<{
    species: Species | null;
    hint: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    capture: Capture;
    alreadyCaught: boolean;
    points: number;
  } | null>(null);
  useEffect(() => {
    api<{ species: Species; hint: string }>(`encounters/${token}`)
      .then(setEncounter)
      .catch((e) => setError(e.message));
  }, [token]);
  async function capture() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{
        capture: Capture;
        alreadyCaught: boolean;
        points: number;
      }>("captures/claim", "POST", { token });
      setResult(r);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={`capture-panel panel ${result ? "captured" : ""}`}>
      <span className="eyebrow">
        {result ? "DISCOVERY SAVED" : "A WILD ENCOUNTER"}
      </span>
      {encounter && <Creature species={result?.capture.species ?? encounter.species ?? undefined} mystery={!result} />}
      <h1>
        {result
          ? `${result.capture.species.name}, caught!`
          : encounter
            ? encounter.species ? `You found ${encounter.species.name}!` : "Discover your station Pokémon"
            : "Reading encounter…"}
      </h1>
      <p>
        {result
          ? result.alreadyCaught
            ? "This encounter is already in your collection. No duplicate was added."
            : `A new story for your field journal. +${result.points} adventure points.`
          : encounter?.hint ||
            "Tap Catch to claim this encounter and save it to your collection."}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!result && encounter && (
        <button onClick={capture} disabled={busy}>
          {busy ? "Confirming capture…" : "Catch Pokémon"}{" "}
          <span className="brand-ball" />
        </button>
      )}
      {result && (
        <div className="actions">
          <Link className="button" href="/pokedex">
            View collection
          </Link>
          <Link className="button secondary" href="/team">
            Add to a team
          </Link>
          <Link className="text-link" href="/scan">
            Keep exploring →
          </Link>
        </div>
      )}
    </section>
  );
}
function TeamBuilder() {
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [rules, setRules] = useState<EventRulesSummary | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("Campus explorers");
  const [editing, setEditing] = useState<string | null>(null);
  const [editingCaptureId, setEditingCaptureId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    Promise.all([
      api<Capture[]>("collection"),
      api<Team[]>("teams"),
      api<{ rules: EventRulesSummary }>("rules"),
    ]).then(([c, t, r]) => {
      setCaptures(c);
      setTeams(t);
      setRules(r.rules);
    });
  useEffect(() => {
    void load().catch((e) => setMessage(e.message));
  }, []);
  async function save() {
    setBusy(true);
    try {
      await api(
        editing ? `teams/${editing}` : "teams",
        editing ? "PATCH" : "POST",
        { name, captureIds: selected },
      );
      setMessage("Team saved and validated by Pokémon Showdown.");
      setSelected([]);
      setEditing(null);
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const editingCapture = captures.find((c) => c.id === editingCaptureId) || null;
  const maxTeam = rules?.maxTeam ?? 6;
  return (
    <>
      <Heading
        eyebrow="BETTER TOGETHER"
        title="Meet your dream team."
        text={
          rules
            ? `Gen ${rules.generation} · ${rules.battleFormat.toUpperCase()} · Level ${rules.levelCap} · Customize each Pokémon's moveset and build a team of ${rules.minTeam}–${rules.maxTeam}.`
            : "Customize each Pokémon's moveset and choose up to six captured Pokémon."
        }
      />
      {editingCapture && (
        <MovesetEditor
          key={editingCapture.id}
          mode="trainer"
          captureId={editingCapture.id}
          speciesId={editingCapture.species.id}
          speciesName={editingCapture.species.name}
          initialMoves={editingCapture.effectiveMoves || editingCapture.moves}
          initialAbility={editingCapture.ability}
          expectedVersion={editingCapture.movesetVersion}
          onSaved={load}
          onClose={() => setEditingCaptureId(null)}
        />
      )}
      <section className="panel">
        <label>
          Team name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={32}
          />
        </label>
        <div className="team-slots">
          {Array.from({ length: maxTeam }, (_, i) => {
            const c = captures.find((c) => c.id === selected[i]);
            const moves = c?.effectiveMoves?.length ? c.effectiveMoves : c?.moves || [];
            return (
              <div key={i} className={`team-slot ${c ? "filled" : ""}`}>
                {c ? (
                  <>
                    <strong>{c.species.name}</strong>
                    <span className="fine">{c.species.types.join(" / ")}</span>
                    {moves.length > 0 && (
                      <div className="move-pills">
                        {moves.map((m) => (
                          <span className="move-pill" key={m}>
                            {m}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setEditingCaptureId(c.id)}
                      >
                        Customize moves
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() =>
                          setSelected(selected.filter((x) => x !== c.id))
                        }
                      >
                        Remove
                      </button>
                      {i > 0 && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            const next = [...selected];
                            [next[i - 1], next[i]] = [next[i], next[i - 1]];
                            setSelected(next);
                          }}
                        >
                          Move left
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <Plus size={24} />
                    <small>SLOT {i + 1}</small>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="actions">
          <button onClick={save} disabled={!selected.length || busy}>
            {busy ? "Validating…" : editing ? "Save changes" : "Save team"}
          </button>
          {editing && (
            <button
              className="secondary"
              onClick={() => {
                setEditing(null);
                setSelected([]);
              }}
            >
              Cancel editing
            </button>
          )}
        </div>
        <p role="status">{message}</p>
      </section>
      <h2>Your captured Pokémon</h2>
      {!captures.length ? (
        <Empty
          title="Your team starts with a discovery."
          text="Find a campus QR code and catch your first Pokémon."
        />
      ) : (
        <div className="capture-grid">
          {captures.map((c) => {
            const moves = c.effectiveMoves?.length ? c.effectiveMoves : c.moves || [];
            const inTeam = selected.includes(c.id);
            return (
              <div className="panel capture-card" key={c.id}>
                <div className="card-top">
                  <div className="actions">
                    {eventSpecies.includes(c.species.id) && (
                      <img
                        src={`/sprites/${c.species.id}.png`}
                        alt={c.species.name}
                        width={48}
                        height={48}
                        loading="lazy"
                        decoding="async"
                        style={{ imageRendering: "pixelated" }}
                      />
                    )}
                    <strong>{c.species.name}</strong>
                  </div>
                  <span className="fine">{c.species.types.join(" / ")}</span>
                </div>
                {moves.length > 0 && (
                  <div className="move-pills">
                    {moves.map((m) => (
                      <span className="move-pill" key={m}>
                        {m}
                      </span>
                    ))}
                  </div>
                )}
                {c.matchup && c.matchup.weaknesses.length > 0 && (
                  <span className="fine">
                    Weak: {c.matchup.weaknesses.map((w) => w.type).join(", ")}
                  </span>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={inTeam || selected.length >= maxTeam}
                    onClick={() => setSelected([...selected, c.id])}
                  >
                    {inTeam ? "In team" : "Add to team"} <Plus size={14} />
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => setEditingCaptureId(c.id)}
                  >
                    Customize moves
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <h2>Saved teams</h2>
      <div className="journey-grid">
        {teams.map((t) => (
          <section className="panel" key={t.id}>
            <span className="eyebrow">
              {t.active ? "ACTIVE TEAM" : "SAVED TEAM"}
            </span>
            <h3>{t.name}</h3>
            <div className="saved-team-members">
              {t.members.map((m) => (
                <div className="fine" key={m.captureId}>
                  <strong>{m.capture.species.name}:</strong>{" "}
                  {(m.set?.moves || []).join(", ")}
                </div>
              ))}
            </div>
            <div className="actions">
              <button
                className="secondary"
                onClick={() => {
                  setEditing(t.id);
                  setName(t.name);
                  setSelected(t.members.map((m) => m.captureId));
                }}
              >
                Edit
              </button>
              {!t.active && (
                <button
                  onClick={async () => {
                    try {
                      await api(`teams/${t.id}/activate`, "POST", {});
                      await load();
                    } catch (e) {
                      setMessage((e as Error).message);
                    }
                  }}
                >
                  Make active
                </button>
              )}
              <a
                className="text-link"
                href={`/api/teams/${t.id}/export`}
                download
              >
                Export
              </a>
              <button
                className="quiet"
                onClick={async () => {
                  if (confirm(`Delete ${t.name}?`)) {
                    try {
                      await api(`teams/${t.id}`, "DELETE", {});
                      await load();
                    } catch (e) {
                      setMessage((e as Error).message);
                    }
                  }
                }}
              >
                Delete
              </button>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
function Gyms() {
  const [codes,setCodes] = useState<Record<string,string>>({});
  const [gyms, setGyms] = useState<Gym[]>([]);
  const [queue, setQueue] = useState<
    {
      id: string;
      status: string;
      gym: { name: string };
      battle?: { id: string };
    }[]
  >([]);
  const [message, setMessage] = useState("");
  const load = () =>
    Promise.all([api<Gym[]>("gyms"), api<typeof queue>("challenges")]).then(
      ([g, q]) => {
        setGyms(g);
        setQueue(q);
      },
    );
  useEffect(() => {
    void load().catch((e) => setMessage(e.message));
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load().catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, []);
  const officialGyms = gyms.filter((g) => g.category === "OFFICIAL_GYM");
  const rocketEncounters = gyms.filter((g) => g.category === "TEAM_ROCKET");
  const legacyGyms = gyms.filter(
    (g) => g.category !== "OFFICIAL_GYM" && g.category !== "TEAM_ROCKET",
  );

  const renderCard = (g: Gym, isRocket = false) => (
    <section
      className="panel gym-card"
      key={g.id}
      style={{
        borderColor: isRocket
          ? "#e11d48"
          : g.badgeMeta?.color || undefined,
      }}
    >
      <span className="pill">
        {g.availabilityLabel || (g.available ? "Available" : "Offline")} ·{" "}
        {isRocket ? "Team Rocket" : g.type}
      </span>
      {g.badgeMeta ? (
        <OfficialBadgeIcon
          code={g.officialCode}
          color={g.badgeMeta.color}
          secondaryColor={g.badgeMeta.secondaryColor}
          icon={g.badgeMeta.icon}
          earned={true}
          size={48}
        />
      ) : (
        <Shield size={48} />
      )}
      <h2>{g.name}</h2>
      <p>{g.description}</p>
      <strong>
        {isRocket
          ? `Team Rocket Encounter · ${g.reward} pts (No Official Badge)`
          : `${g.badgeName} · ${g.reward} points`}
      </strong>
      <label>
        {isRocket ? "Team Rocket code" : "Gym representative’s code"}
        <input
          inputMode="numeric"
          maxLength={6}
          value={codes[g.id] || ""}
          onChange={(e) =>
            setCodes({
              ...codes,
              [g.id]: e.target.value.replace(/[^0-9]/g, ""),
            })
          }
        />
      </label>
      <button
        disabled={!g.available || codes[g.id]?.length !== 6}
        onClick={async () => {
          try {
            await api(`gyms/${g.id}/challenge`, "POST", { code: codes[g.id] });
            setMessage(
              isRocket
                ? "Team Rocket challenge queued. Await acceptance."
                : "Challenge queued. A gym representative will accept it here.",
            );
            await load();
          } catch (e) {
            setMessage((e as Error).message);
          }
        }}
      >
        {isRocket ? "Challenge Team Rocket" : "Challenge gym"}{" "}
        <Swords size={16} />
      </button>
    </section>
  );

  return (
    <>
      <Heading
        eyebrow="A CHALLENGE AWAITS"
        title="Official Gyms & Encounters."
        text="Defeat all eight official gyms to earn their permanent badges, or take on Team Rocket encounters for bonus points."
      />
      <p role="status">{message}</p>

      <h2>Official Gyms (8 Permanent Badges)</h2>
      <div className="journey-grid">
        {officialGyms.map((g) => renderCard(g, false))}
      </div>

      {rocketEncounters.length > 0 && (
        <>
          <h2 style={{ marginTop: 24 }}>Team Rocket Encounters (Bonus Points · Non-Badge)</h2>
          <div className="journey-grid">
            {rocketEncounters.map((g) => renderCard(g, true))}
          </div>
        </>
      )}

      {legacyGyms.length > 0 && (
        <div className="journey-grid" style={{ marginTop: 16 }}>
          {legacyGyms.map((g) => renderCard(g, false))}
        </div>
      )}
      {!gyms.length && (
        <Empty
          title="The gyms are getting ready."
          text="The organiser will publish gyms and assign their leaders here."
        />
      )}
      <h2>Your challenge queue</h2>
      {queue.map((q) => (
        <div className="list-row" key={q.id}>
          <strong>{q.gym.name}</strong>
          <span>{q.status}</span>
          {q.battle && (
            <Link className="button secondary" href={`/battle/${q.battle.id}`}>
              Enter battle
            </Link>
          )}
        </div>
      ))}
    </>
  );
}
function Leaderboard() {
  const [rows, setRows] = useState<
    { id: string; name: string; points: number }[]
  >([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api<typeof rows>("leaderboard")
      .then(setRows)
      .catch((e) => setError(e.message));
  }, []);
  return (
    <>
      <Heading
        eyebrow="THE CAMPUS EXPLORERS"
        title="A little friendly competition."
        text="Rankings count only confirmed captures and verified gym victories."
      />
      {error && <p role="alert">{error}</p>}
      <div className="panel">
        {rows.map((r, i) => (
          <div className="list-row" key={r.id}>
            <span className="rank">{String(i + 1).padStart(2, "0")}</span>
            <strong>{r.name}</strong>
            <span>{r.points} pts</span>
          </div>
        ))}
        {!rows.length && (
          <Empty
            title="The first chapter is still unwritten."
            text="Be the first trainer to make a discovery."
          />
        )}
      </div>
    </>
  );
}
function Badges({ profile }: { profile: Profile }) {
  const earnedCount = profile.officialBadgeCount ?? profile.badges.length;
  const totalCount = profile.officialBadgesTotal ?? 8;
  return (
    <>
      <Heading
        eyebrow="PROOF OF YOUR ADVENTURE"
        title="Every badge tells a story."
        text={`${earnedCount}/${totalCount} Official Gym Badges · ${profile.captureCount} encounters caught`}
      />
      {profile.officialBadgeCatalog && profile.officialBadgeCatalog.length > 0 ? (
        <OfficialBadgeCase
          badges={profile.officialBadgeCatalog}
          earnedCount={earnedCount}
          total={totalCount}
        />
      ) : (
        <div className="journey-grid">
          {profile.badges.map((b) => (
            <section className="panel" key={b.id}>
              <Shield size={50} />
              <h2>{b.gym.badgeName}</h2>
              <p>
                {b.gym.name} · {b.gym.type}
              </p>
            </section>
          ))}
        </div>
      )}
      <section className="panel" style={{ marginTop: 16 }}>
        <h2>Field milestones</h2>
        {[
          [1, "First discovery"],
          [10, "Campus explorer"],
          [25, "Seasoned collector"],
        ].map(([n, label]) => (
          <div className="list-row" key={String(n)}>
            <strong>{label}</strong>
            <span>
              {profile.captureCount >= Number(n)
                ? "Achieved"
                : `${profile.captureCount} / ${n} captures`}
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
function History() {
  const [rows, setRows] = useState<
    { id: string; status: string; createdAt: string; gym: { name: string } }[]
  >([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api<typeof rows>("battles")
      .then(setRows)
      .catch((e) => setError(e.message));
  }, []);
  return (
    <>
      <Heading title="Your battle journal." />
      {error && <p role="alert">{error}</p>}
      {rows.map((r) => (
        <div className="list-row" key={r.id}>
          <strong>{r.gym.name}</strong>
          <span>
            {new Date(r.createdAt).toLocaleString("en-IN", {
              timeZone: "Asia/Kolkata",
            })}{" "}
            IST · {r.status}
          </span>
          {["PREPARING", "QUEUED", "ACTIVE"].includes(r.status) && (
            <Link href={`/battle/${r.id}`}>Rejoin →</Link>
          )}
        </div>
      ))}
      {!rows.length && (
        <Empty
          title="Your first match is waiting."
          text="Visit the gyms to challenge a leader."
        />
      )}
    </>
  );
}
function ProfileSettings({
  profile,
  refresh,
}: {
  profile: Profile;
  refresh: () => Promise<void>;
}) {
  const [name, setName] = useState(profile.user.name);
  const [message, setMessage] = useState("");
  return (
    <>
      <Heading title="Your trainer identity." />
      <form
        className="panel"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api("me", "PATCH", { name });
            await refresh();
            setMessage("Trainer name saved.");
          } catch (e) {
            setMessage((e as Error).message);
          }
        }}
      >
        <label>
          Trainer name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            minLength={2}
            maxLength={32}
          />
        </label>
        <p>{profile.user.email}</p>
        <button>Save profile</button>
        <p role="status">{message}</p>
      </form>
    </>
  );
}
function Leader() {
  type RosterDetail = {
    speciesId: string;
    name: string;
    num: number;
    types: string[];
    abilities: string[];
    moves: string[];
    ability: string;
    customized: boolean;
    matchup: MatchupSummary;
  };
  type Dashboard = {
    entryCode: string;
    gym: Gym & {
      roster: string[];
      team: { species: string; moves?: string[]; ability?: string }[];
      teamVersion?: number;
    };
    rules?: EventRulesSummary;
    rosterDetails?: RosterDetail[];
    challenges: {
      id: string;
      trainerId: string;
      status: string;
      battle?: { id: string };
    }[];
  };
  const [data, setData] = useState<Dashboard | null>(null);
  const [message, setMessage] = useState("");
  const [rosterOrder, setRosterOrder] = useState<string[]>([]);
  const [orderDirty, setOrderDirty] = useState(false);
  const [editingSpeciesId, setEditingSpeciesId] = useState<string | null>(null);
  const load = () =>
    api<Dashboard>("gym-leader/dashboard").then((d) => {
      setData(d);
      setRosterOrder((prev) => {
        if (prev.length > 0 && orderDirty) return prev;
        return d.gym.team.map((s) =>
          s.species.toLowerCase().replace(/[^a-z0-9]/g, ""),
        );
      });
    });
  useEffect(() => {
    void load().catch((e) => setMessage(e.message));
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load().catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [orderDirty]);
  async function action(path: string, body: unknown, method = "POST") {
    try {
      await api(path, method, body);
      setOrderDirty(false);
      await load();
      setMessage("Saved.");
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  const maxTeam = data?.rules?.maxTeam ?? 6;
  const minTeam = data?.rules?.minTeam ?? 1;
  const editingDetail =
    data?.rosterDetails?.find((r) => r.speciesId === editingSpeciesId) || null;
  const activeDetails = rosterOrder
    .map((id) => data?.rosterDetails?.find((r) => r.speciesId === id))
    .filter((r): r is RosterDetail => Boolean(r));
  const weaknessCounts: Record<string, number> = {};
  for (const d of activeDetails) {
    for (const w of d.matchup.weaknesses) {
      weaknessCounts[w.type] = (weaknessCounts[w.type] || 0) + 1;
    }
  }
  const sharedWeaknesses = Object.entries(weaknessCounts)
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1]);

  return (
    <>
      <Heading
        eyebrow="GYM LEADER FIELD DESK"
        title={data?.gym.name || "Your gym dashboard"}
        text={
          data?.rules
            ? `Gen ${data.rules.generation} · ${data.rules.battleFormat.toUpperCase()} · Level ${data.rules.levelCap} · Customize movesets and prepare your battle order before accepting challenges.`
            : undefined
        }
      />
      <p role="status">{message}</p>
      {data && editingDetail && (
        <MovesetEditor
          key={editingDetail.speciesId}
          mode="gym-leader"
          speciesId={editingDetail.speciesId}
          speciesName={editingDetail.name}
          initialMoves={editingDetail.moves}
          initialAbility={editingDetail.ability}
          expectedVersion={data.gym.teamVersion}
          onSaved={load}
          onClose={() => setEditingSpeciesId(null)}
        />
      )}
      {data && (
        <>
          <section className="panel">
            <button
              onClick={() =>
                action(
                  "gym-leader/availability",
                  { available: !data.gym.available },
                  "PATCH",
                )
              }
            >
              {data.gym.available ? "Go offline" : "Open for challenges"}
            </button>
            <h2>Gym entry code</h2>
            <p>
              Give trainers this code to challenge your gym. It changes every ten
              minutes.
            </p>
            <strong>{data.entryCode}</strong>
          </section>

          <section className="panel">
            <h2>Active battle team ({rosterOrder.length}/{maxTeam})</h2>
            <p className="fine">
              Reorder your starting lineup or customize individual Pokémon movesets.
              Changes apply to future battles without affecting ongoing matches.
            </p>
            {sharedWeaknesses.length > 0 && (
              <p className="fine">
                <strong>Team shared weaknesses:</strong>{" "}
                {sharedWeaknesses
                  .map(([t, n]) => `${t} (${n} Pokémon)`)
                  .join(", ")}
              </p>
            )}
            <div className="team-slots">
              {rosterOrder.map((spId, idx) => {
                const detail = data.rosterDetails?.find(
                  (r) => r.speciesId === spId,
                );
                return (
                  <div className="team-slot filled" key={spId}>
                    <strong>
                      #{idx + 1} {detail?.name || spId}
                    </strong>
                    {detail && (
                      <>
                        <span className="fine">{detail.types.join(" / ")}</span>
                        <div className="move-pills">
                          {detail.moves.map((m) => (
                            <span className="move-pill" key={m}>
                              {m}
                            </span>
                          ))}
                        </div>
                        {detail.matchup.weaknesses.length > 0 && (
                          <span className="fine">
                            Weak: {detail.matchup.weaknesses.map((w) => w.type).join(", ")}
                          </span>
                        )}
                      </>
                    )}
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setEditingSpeciesId(spId)}
                      >
                        Customize moves
                      </button>
                      {idx > 0 && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            const next = [...rosterOrder];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            setRosterOrder(next);
                            setOrderDirty(true);
                          }}
                        >
                          Move up
                        </button>
                      )}
                      {idx < rosterOrder.length - 1 && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            const next = [...rosterOrder];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            setRosterOrder(next);
                            setOrderDirty(true);
                          }}
                        >
                          Move down
                        </button>
                      )}
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => {
                          setRosterOrder(rosterOrder.filter((x) => x !== spId));
                          setOrderDirty(true);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <button
              disabled={
                rosterOrder.length < minTeam || rosterOrder.length > maxTeam
              }
              onClick={() =>
                action(
                  "gym-leader/team",
                  {
                    speciesIds: rosterOrder,
                    expectedVersion: data.gym.teamVersion,
                  },
                  "PATCH",
                )
              }
            >
              Save gym team configuration
            </button>

            <h3>Approved gym roster</h3>
            <div className="capture-grid">
              {(data.rosterDetails || []).map((r) => {
                const inTeam = rosterOrder.includes(r.speciesId);
                return (
                  <div className="panel capture-card" key={r.speciesId}>
                    <div className="card-top">
                      <div className="actions">
                        {eventSpecies.includes(r.speciesId) && (
                          <img
                            src={`/sprites/${r.speciesId}.png`}
                            alt={r.name}
                            width={48}
                            height={48}
                            loading="lazy"
                            decoding="async"
                            style={{ imageRendering: "pixelated" }}
                          />
                        )}
                        <strong>{r.name}</strong>
                      </div>
                      <span className="fine">{r.types.join(" / ")}</span>
                    </div>
                    <div className="move-pills">
                      {r.moves.map((m) => (
                        <span className="move-pill" key={m}>
                          {m}
                        </span>
                      ))}
                    </div>
                    {r.matchup.weaknesses.length > 0 && (
                      <span className="fine">
                        Weak: {r.matchup.weaknesses.map((w) => w.type).join(", ")}
                      </span>
                    )}
                    {r.matchup.resistances.length > 0 && (
                      <span className="fine">
                        Resists:{" "}
                        {r.matchup.resistances.map((x) => x.type).join(", ")}
                      </span>
                    )}
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        disabled={inTeam || rosterOrder.length >= maxTeam}
                        onClick={() => {
                          setRosterOrder([...rosterOrder, r.speciesId]);
                          setOrderDirty(true);
                        }}
                      >
                        {inTeam ? "In team" : "Add to team"}
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => setEditingSpeciesId(r.speciesId)}
                      >
                        Customize moves
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <h2>Challenge queue</h2>
          {data.challenges.map((c) => (
            <div className="list-row" key={c.id}>
              <strong>Trainer {c.trainerId.slice(-6)}</strong>
              <span>{c.status}</span>
              {c.status === "PENDING" && (
                <div className="actions">
                  <button
                    onClick={() =>
                      action(`gym-leader/challenges/${c.id}/accept`, {})
                    }
                  >
                    Accept
                  </button>
                  <button
                    className="secondary"
                    onClick={() =>
                      action(`gym-leader/challenges/${c.id}/decline`, {})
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
          ))}
        </>
      )}
    </>
  );
}
function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <Compass size={32} />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function Guide({ page }: { page: string }) {
  return (
    <>
      <Heading
        eyebrow="POKÉHUNT FIELD GUIDE"
        title={
          page === "/privacy"
            ? "Your adventure. Your data."
            : page === "/rules"
              ? "Play fair. Explore kindly."
              : "A small guide to a big adventure."
        }
      />
      <div className="panel prose">
        {page === "/privacy" ? (
          <>
            <h2>What we store</h2>
            <p>
              Your verified university Google identity, email, trainer name,
              captures, teams, battle records and scores. Google access is
              limited to identity, email and profile; we do not request Gmail,
              Drive or contacts access.
            </p>
            <h2>Who can see it</h2>
            <p>
              Your trainer name and score appear in event rankings. Your email
              is private to you and authorised organisers. No location tracking
              is used. Sensitive encounter locations are administrator-only.
            </p>
            <h2>Retention and removal</h2>
            <p>
              Ask the event organiser to correct, export or remove your account.
              Proposed event policy: remove personal records 90 days after the
              event unless participants agree otherwise. The organiser must
              publish a contact and approve this policy before launch. Automated
              deletion is not enabled.
            </p>
          </>
        ) : (
          <>
            <h2>01. Find a code</h2>
            <p>
              Explore permitted campus spaces and look for official PokéHunt QR
              cards. Keep paths clear, respect classes and do not enter
              restricted areas.
            </p>
            <h2>02. Scan, then catch</h2>
            <p>
              Open Scan for the in-app camera, or use your phone’s camera on a
              link QR. A text QR starts with POKEHUNT: and can be scanned or
              pasted in the app. Sign in, then tap Catch. The server confirms
              each capture before it appears in your collection.
            </p>
            <h2>03. Build your team</h2>
            <p>
              Choose up to six owned Pokémon. Casual teams receive legal
              level-50 movesets and are validated by Pokémon Showdown. Activate
              the team you want to battle with.
            </p>
            <h2>04. Earn your badge</h2>
            <p>
              Challenge an available Gym Leader during hunting or battling. Once
              accepted, enter the arena from your challenge queue. Each turn
              allows 120 seconds; this also covers temporary disconnections. If
              both players time out, the match is a tie. Service interruptions
              cancel matches without rewards.
            </p>
            <h2>Fair play</h2>
            <p>
              Do not share QR photographs or encounter secrets. Static codes
              cannot prove physical presence. Organisers may use staffed
              checkpoints and rotate codes. Each trainer may claim an encounter
              once.
            </p>
            <h2>Having trouble?</h2>
            <p>
              Camera access requires HTTPS (or localhost) and permission. Try
              pasting the code if the camera is unavailable. Captures and
              battles need internet. An inactive, expired or exhausted encounter
              cannot be claimed; contact your event organiser.
            </p>
            <h2>Schedule</h2>
            <p>
              The organiser controls registration, hunting, battling, finals and
              completion phases. Event times are shown in Asia/Kolkata. A public
              schedule and organiser contact must be supplied before launch.
            </p>
          </>
        )}
      </div>
    </>
  );
}
