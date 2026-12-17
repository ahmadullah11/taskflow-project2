import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import jwt from "jsonwebtoken";
import { AUTH_COOKIE_NAME, JWT_SECRET } from "@/lib/auth-constants";

/**
 * Routes that require an authenticated session. Every dashboard route must be
 * listed here so unauthenticated visitors are redirected to /login before the
 * page is ever rendered.
 */
const PROTECTED_ROUTES = ["/", "/tasks", "/timesheet", "/users"];

/**
 * Public auth pages. Signed-in users are sent straight to the dashboard.
 */
const AUTH_ROUTES = ["/login", "/signup"];

function matchesRoute(pathname: string, route: string): boolean {
  if (route === "/") return pathname === "/";
  return pathname === route || pathname.startsWith(`${route}/`);
}

function isAuthenticated(token: string | undefined): boolean {
  if (!token) return false;

  try {
    jwt.verify(token, JWT_SECRET);
    return true;
  } catch {
    return false;
  }
}

const ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization";

/**
 * Build CORS headers for an /api/* request. The origin is echoed back (never
 * "*" when a real Origin is present) so credentialed requests work in browsers.
 */
function buildCorsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin && origin !== "null" ? origin : "*",
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/")) {
    const origin = request.headers.get("origin");

    // Answer CORS preflight directly. Returning every header here matters
    // because config-level headers are not applied to a response built by the
    // proxy itself.
    if (request.method === "OPTIONS") {
      return new NextResponse(null, {
        status: 200,
        headers: buildCorsHeaders(origin),
      });
    }

    // Simple/actual requests: echo the origin (and tell caches to vary on it).
    // The static CORS headers come from next.config.ts.
    const res = NextResponse.next();
    res.headers.set(
      "Access-Control-Allow-Origin",
      origin && origin !== "null" ? origin : "*"
    );
    res.headers.append("Vary", "Origin");
    return res;
  }

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const authenticated = isAuthenticated(token);

  // Public registration is closed. Accounts are created by the Admin from the
  // Team dashboard instead.
  if (pathname === "/register") {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  if (PROTECTED_ROUTES.some((route) => matchesRoute(pathname, route))) {
    if (!authenticated) {
      const loginUrl = new URL("/login", request.url);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  if (AUTH_ROUTES.some((route) => matchesRoute(pathname, route)) && authenticated) {
    return NextResponse.redirect(new URL("/tasks", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/",
    "/api/:path*",
    "/tasks/:path*",
    "/timesheet/:path*",
    "/users/:path*",
    "/login",
    "/signup",
    "/register",
  ],
};
