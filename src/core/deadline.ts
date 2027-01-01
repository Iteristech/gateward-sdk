/** Runs `run` with a signal that fires when `signal` does or after `ms`. The
 *  time limit is raced as well as aborted: a custom fetch may ignore signals. */
export async function withDeadline<T>(
  doing: string,
  run: (signal: AbortSignal | undefined) => Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<T> {
  if (!Number.isFinite(ms)) return run(signal);
  const abort = new AbortController();
  const follow = () => abort.abort(signal?.reason);
  if (signal?.aborted) follow();
  signal?.addEventListener("abort", follow, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms} ms ${doing}`));
      abort.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(abort.signal), expired]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", follow);
  }
}
