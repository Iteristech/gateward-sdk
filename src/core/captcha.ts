import type { CaptchaChallenge } from "./types.js";

/** Draws the widget and resolves with what it returns. The request that needed
 *  it is sent again with that token. Reject to give up: the call rejects too. */
export type OnCaptcha = (challenge: CaptchaChallenge) => Promise<string>;

interface TurnstileApi {
  render(box: HTMLElement, params: Record<string, unknown>): string;
  remove(id: string): void;
}

const ORIGIN = "https://challenges.cloudflare.com";
let loading: Promise<TurnstileApi> | undefined;

const loaded = () => (globalThis as { turnstile?: TurnstileApi }).turnstile;

/** An app that already loads the script (with a CSP nonce, say) keeps its own. */
async function load(): Promise<TurnstileApi> {
  const api = loaded();
  if (api) return api;
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${ORIGIN}/turnstile/v0/api.js?render=explicit`;
    const fail = () => {
      loading = undefined;
      script.remove();
      reject(new Error(`could not load Turnstile: does your Content-Security-Policy allow ${ORIGIN}?`));
    };
    // A blocker can answer with an empty script, which loads just fine.
    script.onload = () => {
      const api = loaded();
      if (api) resolve(api);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

/** Cloudflare Turnstile inside `container` (a selector, or a function for one
 *  that appears later), only while someone has to pass it. `params` go to
 *  `turnstile.render`: `theme`, `size`, `language`. */
export function turnstile(
  container: string | (() => HTMLElement | null),
  params: Record<string, unknown> = {},
): OnCaptcha {
  return async ({ site_key }) => {
    const host =
      typeof container === "string"
        ? document.querySelector<HTMLElement>(container)
        : container();
    if (!host) throw new Error("there is no container for the captcha on this page");
    const api = await load();
    const box = document.createElement("div");
    host.append(box);
    let id: string | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        const fail = (code: string) => {
          reject(new Error(`Turnstile failed: ${code}`));
          return true;
        };
        id = api.render(box, {
          ...params,
          sitekey: site_key,
          retry: "never",
          callback: resolve,
          "error-callback": (code?: string) => fail(code ?? "unknown error"),
          "unsupported-callback": () => fail("unsupported browser"),
          "timeout-callback": () => fail("nobody answered in time"),
          "expired-callback": () => fail("the answer expired"),
        });
      });
    } finally {
      if (id !== undefined) api.remove(id);
      box.remove();
    }
  };
}
