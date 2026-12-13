/**
 * Outlook's bearer token for the mail and calendar tools (operations.ts), taken from a browser
 * reached over CDP: the OpenClaw host's own signed-in browser. This is the same idea as the
 * Railway kit's transport (deploy/railway/browser.mjs), without Playwright MCP: when no token is
 * fresh enough, Outlook on the web is opened in a background tab of that browser, signed in as
 * browser navigation would (src/sso/browser-session.ts), and the token is read from Outlook's own
 * first request to its service. The tab is then closed. The token stays in this process and is
 * never part of a tool result.
 *
 * Outlook's startup data names the signed-in mailbox; a token from another account's mailbox is
 * refused (OUTLOOK_ACCOUNT_MISMATCH).
 */
import type { CdpTab } from "../sso/cdp-driver.js";
import { withCdpTab } from "../sso/cdp-driver.js";
import { navigateSignedIn, type BrowserDriver, type BrowserIdp } from "../sso/browser-session.js";
import { watchOutlookStartup } from "../sso/outlook-startup.js";
import { jwtExpiry, OwaError, type OwaToken, type OwaTransport } from "./client.js";

export const OUTLOOK_MAIL = "https://outlook.cloud.microsoft/mail/";
const SERVICE = /^https:\/\/(outlook\.(?:cloud\.microsoft|office\.com|office365\.com))\/owa\/(?:published\/)?service\.svc(?:\?|$)/;
/** A token this close to expiry is replaced before use. */
const MARGIN_MS = 5 * 60_000;
const WAIT_MS = 45_000;
const CONFIRM_MS = 5_000;
const LOAD_MS = 30_000;

export interface CdpOwaOptions {
  /** The browser's HTTP(S) CDP endpoint, started if the host can start it. */
  cdpUrl(): Promise<string>;
  /** The Vanderbilt account the mailbox must belong to. */
  email(): string;
  /** Re-mint the named sessions (empty: none) and load the stored sessions into the browser. */
  reload(force: BrowserIdp[]): Promise<void>;
  log?(message: string): void;
  /** Tests replace the CDP tab. */
  openTab?: typeof withCdpTab;
  waitMs?: number;
}

type Captured = OwaToken & { capturedAt: number };

/** The bearer token and routing hint in one of Outlook's own service requests, if it is one. */
export function tokenFromRequest(url: string, headers: Record<string, unknown>, now = Date.now()): Captured | undefined {
  const match = SERVICE.exec(url);
  if (!match) return undefined;
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (typeof v === "string") lower[k.toLowerCase()] = v;
  const auth = lower.authorization ?? "";
  if (!/^Bearer\s+\S+\.\S+\.\S+$/i.test(auth)) return undefined;
  const token = auth.replace(/^Bearer\s+/i, "");
  return {
    token,
    origin: `https://${match[1]}`,
    anchorMailbox: lower["x-anchormailbox"],
    expiresAt: jwtExpiry(token) ?? now + 30 * 60_000,
    capturedAt: now,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A BrowserDriver over one CDP tab, for navigateSignedIn. */
function tabDriver(tab: CdpTab, opts: CdpOwaOptions): BrowserDriver {
  const evaluate = (expression: string) => tab.evaluate(`(${expression})`).catch(() => null);
  const describe = async (error?: string) => {
    const here = (await evaluate("({ url: location.href, title: document.title })")) as { url?: string; title?: string } | null;
    return { text: `- Page URL: ${here?.url ?? "about:blank"}\n- Page Title: ${here?.title ?? ""}${error ? `\n${error}` : ""}`, isError: !!error };
  };
  return {
    async navigate(url) {
      const nav = await tab.send<{ errorText?: string }>("Page.navigate", { url }).catch((e: Error) => ({ errorText: e.message }));
      if (nav.errorText) return describe(nav.errorText);
      const deadline = Date.now() + LOAD_MS;
      while (Date.now() < deadline) {
        await sleep(500);
        if ((await evaluate("document.readyState")) !== "loading") break;
      }
      return describe();
    },
    snapshot: () => describe(),
    evaluate,
    reload: (force) => opts.reload(force),
    email: () => opts.email(),
    log: (message) => opts.log?.(message),
  };
}

export function cdpOwaTransport(opts: CdpOwaOptions): OwaTransport {
  let current: Captured | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const usable = (t: Captured | undefined, since: number): t is Captured => !!t && t.expiresAt - Date.now() > MARGIN_MS && t.capturedAt > since;

  async function capture(since: number): Promise<Captured> {
    if (usable(current, since)) return current;
    const open = opts.openTab ?? withCdpTab;
    const cdpUrl = await opts.cdpUrl();
    return open(cdpUrl, "about:blank", async (tab) => {
      let found: Captured | undefined;
      tab.onEvent?.((method, params) => {
        if (method !== "Network.requestWillBeSent") return;
        const request = params.request as { url?: string; headers?: Record<string, unknown> } | undefined;
        const t = request?.url ? tokenFromRequest(request.url, request.headers ?? {}) : undefined;
        if (t) found = t;
      });
      // Enables Network and bypasses Outlook's service worker, so its requests are visible here.
      const startup = await watchOutlookStartup(tab, opts.email());
      const landed = await navigateSignedIn(tabDriver(tab, opts), OUTLOOK_MAIL);
      if (landed.isError) opts.log?.(`owa: opening Outlook failed: ${landed.text.split("\n").slice(2).join(" ").slice(0, 200)}`);
      const deadline = Date.now() + (opts.waitMs ?? WAIT_MS);
      while (!found && Date.now() < deadline) await sleep(500);
      if (!found) {
        const at = /Page URL: (\S+)/.exec(landed.text)?.[1];
        let origin = "an unknown page";
        try { if (at) origin = new URL(at).origin; } catch { /* keep the default */ }
        throw new OwaError("OWA_NO_TOKEN", `Outlook did not sign in in the browser (it ended on ${origin}).`);
      }
      // The token alone does not say whose mailbox it opens: hand it out only once Outlook's own
      // startup data names the configured account. startup() throws OUTLOOK_ACCOUNT_MISMATCH for
      // another account's mailbox; its body is read asynchronously, so give it a moment to arrive.
      const confirmBy = Math.max(deadline, Date.now() + Math.min(CONFIRM_MS, opts.waitMs ?? WAIT_MS));
      while (startup() === undefined && Date.now() < confirmBy) await sleep(250);
      if (startup() !== true) {
        throw new OwaError("OWA_ACCOUNT_UNCONFIRMED", "Outlook opened in the browser, but its startup data never confirmed which mailbox it is, so its token was not used.");
      }
      opts.log?.("owa: took a fresh Outlook token from the signed-in browser");
      return found;
    });
  }

  return {
    async token(fresh) {
      if (!fresh && usable(current, 0)) return current;
      const since = fresh ? current?.capturedAt ?? 0 : 0;
      const pending = queue.then(() => capture(since));
      queue = pending.catch(() => {});
      current = await pending;
      return current;
    },
  };
}
