const HERE = "http://gateward.invalid";

/** The return path from a login URL's `?next=`, or `fallback` when following
 *  it could leave this origin. Pass the raw value: it is what a link's author
 *  controls. */
export function safeNext(
  next: string | string[] | null | undefined,
  fallback = "/",
): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  try {
    const url = new URL(next, HERE);
    if (url.origin !== HERE) return fallback;
    return collapseSlashes(url.pathname) + url.search + url.hash;
  } catch {
    return fallback;
  }
}

/** `//evil.com/x` is a path here but another origin once it is navigated to. */
export function collapseSlashes(pathname: string): string {
  return pathname.replace(/^\/{2,}/, "/");
}
