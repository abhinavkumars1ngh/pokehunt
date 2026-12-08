"use client";
import {
  Crown,
  Droplets,
  Eye,
  Flame,
  Leaf,
  Lock,
  Moon,
  Mountain,
  Shield,
  Star,
} from "lucide-react";

export type OfficialBadgeItem = {
  code: string;
  name: string;
  type: string;
  badgeName: string;
  color: string;
  secondaryColor: string;
  icon: "flame" | "droplets" | "mountain" | "leaf" | "eye" | "crown" | "moon" | "star";
  earned?: boolean;
};

const ICON_MAP = {
  flame: Flame,
  droplets: Droplets,
  mountain: Mountain,
  leaf: Leaf,
  eye: Eye,
  crown: Crown,
  moon: Moon,
  star: Star,
};

export function OfficialBadgeIcon({
  code,
  color = "#6366f1",
  secondaryColor = "#4f46e5",
  icon = "star",
  earned = true,
  size = 44,
}: {
  code?: string | null;
  color?: string;
  secondaryColor?: string;
  icon?: OfficialBadgeItem["icon"];
  earned?: boolean;
  size?: number;
}) {
  const IconComp = ICON_MAP[icon] ?? Shield;
  return (
    <span
      title={code ? `${code} Official Badge` : "Official Badge"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: "50%",
        background: earned
          ? `linear-gradient(135deg, ${color}, ${secondaryColor})`
          : "rgba(148, 163, 184, 0.14)",
        border: earned ? `2px solid ${color}` : "2px dashed rgba(148, 163, 184, 0.55)",
        color: earned ? "#ffffff" : "rgba(148, 163, 184, 0.75)",
        boxShadow: earned ? `0 4px 14px ${color}55` : "none",
        opacity: earned ? 1 : 0.65,
        flexShrink: 0,
      }}
    >
      {earned ? <IconComp size={Math.round(size * 0.5)} /> : <Lock size={Math.round(size * 0.42)} />}
    </span>
  );
}

export function OfficialBadgeCase({
  badges,
  earnedCount,
  total = 8,
}: {
  badges: OfficialBadgeItem[];
  earnedCount: number;
  total?: number;
}) {
  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div>
          <span className="eyebrow">OFFICIAL GYM BADGE COLLECTION</span>
          <h3 style={{ margin: "2px 0 0" }}>
            {earnedCount}/{total} Official Gym Badges
          </h3>
        </div>
        <span className="pill">
          {earnedCount === total ? "All 8 Badges Earned!" : `${total - earnedCount} remaining`}
        </span>
      </div>
      <div className="capture-grid">
        {badges.map((b) => (
          <div
            key={b.code}
            className="panel capture-card"
            style={{
              opacity: b.earned ? 1 : 0.68,
              borderColor: b.earned ? b.color : undefined,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <OfficialBadgeIcon
              code={b.code}
              color={b.color}
              secondaryColor={b.secondaryColor}
              icon={b.icon}
              earned={Boolean(b.earned)}
              size={42}
            />
            <div>
              <strong>{b.badgeName}</strong>
              <div className="fine">
                {b.name} · {b.earned ? "Earned" : "Locked"}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
