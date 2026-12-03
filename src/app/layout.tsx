import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "PokéHunt · Your campus, your adventure",
  description: "Explore campus. Discover encounters. Build your team.",
  manifest: "/manifest.webmanifest",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
