const LOCK_WAIT_MS = 10_000;

/** Run `task` while no other tab runs one under the same `name`. `exclusive`
 *  is false when that could not be guaranteed: no Web Locks (plain http, old
 *  runtimes) or a holder that never let go.
 *  See docs/ARCHITECTURE/SESSION.md. */
export async function withTabLock<T>(
  name: string | undefined,
  task: (exclusive: boolean) => Promise<T>,
): Promise<T> {
  if (!name) return task(true);
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  if (!locks) return task(false);

  const wait = new AbortController();
  const timer = setTimeout(() => wait.abort(), LOCK_WAIT_MS);
  let granted = false;
  try {
    return await locks.request(name, { signal: wait.signal }, () => {
      granted = true;
      clearTimeout(timer);
      return task(true);
    });
  } catch (err) {
    if (granted) throw err;
    return task(false);
  } finally {
    clearTimeout(timer);
  }
}
