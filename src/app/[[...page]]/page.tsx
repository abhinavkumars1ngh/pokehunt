import { headers } from "next/headers";
import { NextRequest } from "next/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { HuntApp } from "@/components/hunt-app";
import { backendOrigin } from "@/lib/hosting";
export default async function Page({
  params,
}: {
  params: Promise<{ page?: string[] }>;
}) {
  const { page = [] } = await params;
  const path = "/" + page.join("/");
  if (!["/", "/login", "/rules", "/privacy", "/help"].includes(path)) {
    let user: { role: string } | undefined;
    let unavailable = false;
    const backend = backendOrigin();
    if (backend) {
      try {
        const incoming = await headers();
        const response = await fetch(`${backend}/api/me`, {
          headers: { cookie: incoming.get("cookie") || "" },
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
          redirect: "error",
        });
        if (response.ok) user = (await response.json()).user;
        else if (![401, 403].includes(response.status)) unavailable = true;
      } catch {
        unavailable = true;
      }
    } else {
      try {
        const { currentUser } = await import("@/lib/auth");
        user = await currentUser(
          new NextRequest(
            new URL(path, process.env.APP_URL || "http://localhost:3000"),
            { headers: await headers() },
          ),
        );
      } catch {
        /* Login remains required. */
      }
    }
    if (unavailable)
      return (
        <main>
          <h1>The event server is taking a break.</h1>
          <p>
            The website is online, but the organiser’s Mac is currently
            unreachable. Your saved collection will be available when it
            reconnects.
          </p>
          <Link href={path}>Try again</Link> · <Link href="/">Home</Link>
        </main>
      );
    if (!user) redirect(`/login?callbackUrl=${encodeURIComponent(path)}`);
    if (
      (page[0] === "admin" && user.role !== "ADMIN") ||
      (page[0] === "leader" && !["ADMIN", "GYM_LEADER"].includes(user.role))
    )
      return (
        <main>
          <h1>Access restricted</h1>
          <p>Your trainer role cannot access this page.</p>
          <Link href="/">Return home</Link>
        </main>
      );
  }
  return <HuntApp />;
}
