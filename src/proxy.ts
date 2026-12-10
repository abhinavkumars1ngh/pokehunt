import { NextRequest, NextResponse } from "next/server";
import { backendOrigin } from "./lib/hosting";

export function proxy(request: NextRequest) {
  const origin = backendOrigin();
  if (!origin || !new URL(origin).hostname.endsWith(".ngrok-free.dev")) {
    return NextResponse.next();
  }

  // ngrok's free endpoint serves a browser notice unless the proxy identifies its requests.
  const upstream = new URL(origin);
  upstream.pathname = request.nextUrl.pathname;
  upstream.search = request.nextUrl.search;
  const headers = new Headers(request.headers);
  headers.set("ngrok-skip-browser-warning", "pokehunt");
  return NextResponse.rewrite(upstream, { request: { headers } });
}

export const config = { matcher: "/api/:path*" };
