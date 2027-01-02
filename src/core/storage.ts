/** Persisted access + refresh token pair. */
export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds, on this device's clock, when the access token expires. */
  expiresAt: number;
}

/** Notified when the stored pair changes outside this client (another tab). */
export type StorageChangeListener = (
  tokens: TokenSet | null,
  previous: TokenSet | null,
) => void;

/** Pluggable persistence for the auth token pair. Sync or async. */
export interface TokenStorage {
  get(): TokenSet | null | Promise<TokenSet | null>;
  set(tokens: TokenSet): void | Promise<void>;
  clear(): void | Promise<void>;
  /** Optional cross-tab notification; returns an unsubscribe.
   *  See docs/ARCHITECTURE/SESSION.md. */
  subscribe?(listener: StorageChangeListener): () => void;
  /** Names a pair that other tabs share, so they refresh it one at a time.
   *  Leave it out when only this client sees the pair. */
  readonly lockName?: string;
}

/** Default in-memory storage — fine for servers and tests; a browser app
 *  that must survive reloads should pass {@link createWebStorage}. */
export class MemoryStorage implements TokenStorage {
  private tokens: TokenSet | null = null;
  get(): TokenSet | null {
    return this.tokens;
  }
  set(tokens: TokenSet): void {
    this.tokens = tokens;
  }
  clear(): void {
    this.tokens = null;
  }
}

/** Backs the token set with a Web Storage area (localStorage by default).
 *  Throws if there is none: a server, or a browser that blocks it. */
export function createWebStorage(
  key = "gateward.tokens",
  area?: Storage,
): TokenStorage {
  const store = area ?? localStorageOrNull();
  if (!store) throw new Error("no Web Storage available in this runtime");
  return {
    lockName: `gateward.refresh:${key}`,
    get(): TokenSet | null {
      return parseTokens(store.getItem(key));
    },
    set(tokens: TokenSet): void {
      store.setItem(key, JSON.stringify(tokens));
    },
    clear(): void {
      store.removeItem(key);
    },
    subscribe(listener: StorageChangeListener): () => void {
      if (typeof window === "undefined") return () => {};
      // `storage` fires only in the OTHER tabs, so no self-echo to guard.
      const onStorage = (e: StorageEvent) => {
        // A null key is `localStorage.clear()`.
        if (e.key !== key && e.key !== null) return;
        if (e.storageArea && e.storageArea !== store) return;
        listener(parseTokens(e.newValue), parseTokens(e.oldValue));
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
  };
}

function localStorageOrNull(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Blocked by the browser: reading the property is what throws.
    return null;
  }
}

function parseTokens(raw: string | null): TokenSet | null {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as TokenSet | null;
    const usable =
      typeof stored?.accessToken === "string" &&
      typeof stored.refreshToken === "string" &&
      Number.isFinite(stored.expiresAt);
    return usable ? stored : null;
  } catch {
    return null;
  }
}
