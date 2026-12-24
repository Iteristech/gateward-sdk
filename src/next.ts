// Imports nothing from `next`: Web-standard Request/Response only, so this
// also works in Remix, SvelteKit or Hono. See docs/ARCHITECTURE/SESSION.md.
import {
  SESSION_MARKER_COOKIE,
  hasSessionMarker,
} from "./core/session-marker.js";
import { collapseSlashes } from "./core/safe-next.js";

export { safeNext } from "./core/safe-next.js";
export {
  SESSION_MARKER_COOKIE,
  hasSessionMarker,
  withSessionMarker,
  type SessionMarkerOptions,
} from "./core/session-marker.js";

/** Satisfied by `NextRequest`, `Request`, and anything Web-standard. */
export interface GatewardRequest {
  url: string;
  headers: { get(name: string): string | null };
}

export interface MiddlewareOptions {
  /** Paths that require a session. A prefix list, or your own predicate.
   *  {@link loginPath} is always let through, even under `"/"`. */
  protect: string[] | ((pathname: string) => boolean);
  /** Where to send a signed-out visitor (default `/login`). */
  loginPath?: string;
  /** Where to send a signed-in visitor who opens {@link loginPath} — set it
   *  so a logged-in user doesn't land back on the login screen. */
  authenticatedHome?: string;
  /** Query param carrying the originally requested path, so login can bounce
   *  back (read it with {@link safeNext}). `false` to omit (default `"next"`). */
  returnTo?: string | false;
  /** Marker cookie name — must match the one the client writes. */
  cookieName?: string;
  /** Status for the redirect (default 307, preserves the method). */
  status?: number;
}

/** Middleware that redirects on the marker cookie alone. Returns `undefined`
 *  when the request should proceed.
 *
 *  A rendering optimization, NOT a security boundary — authorize in your API.
 *  See docs/ARCHITECTURE/SESSION.md. */
export function createGatewardMiddleware(opts: MiddlewareOptions) {
  const loginPath = opts.loginPath ?? "/login";
  const returnTo = opts.returnTo === undefined ? "next" : opts.returnTo;
  const status = opts.status ?? 307;
  const isProtected =
    typeof opts.protect === "function"
      ? opts.protect
      : prefixMatcher(opts.protect);

  return function gatewardMiddleware(
    request: GatewardRequest,
  ): Response | undefined {
    const url = new URL(request.url);
    const authed = hasSessionMarker(
      request.headers.get("cookie"),
      opts.cookieName ?? SESSION_MARKER_COOKIE,
    );

    const target = new URL(loginPath, url);
    const onLogin =
      target.origin === url.origin && isSamePath(url.pathname, target.pathname);

    if (authed) {
      if (opts.authenticatedHome && onLogin) {
        return redirect(new URL(opts.authenticatedHome, url), status);
      }
      return undefined;
    }

    if (onLogin || !isProtected(url.pathname)) return undefined;

    if (returnTo) {
      // Path + query only — a full URL would allow an open redirect.
      target.searchParams.set(
        returnTo,
        collapseSlashes(url.pathname) + url.search,
      );
    }
    return redirect(target, status);
  };
}

function redirect(target: URL, status: number): Response {
  return new Response(null, {
    status,
    headers: { location: target.toString() },
  });
}

/** Matches whole segments: `/dashboard` never protects `/dashboard-public`. */
function prefixMatcher(prefixes: string[]): (pathname: string) => boolean {
  return (pathname) =>
    prefixes.some(
      (prefix) =>
        pathname === prefix ||
        pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
    );
}

function isSamePath(pathname: string, other: string): boolean {
  return pathname.replace(/\/+$/, "") === other.replace(/\/+$/, "");
}
