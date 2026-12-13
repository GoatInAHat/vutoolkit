/**
 * The mail and calendar tools (operations.ts) for a host whose signed-in browser is reached over
 * CDP, such as OpenClaw's managed browser: the same browser the toolkit's sign-in ceremonies use
 * (src/sso/browser-config.ts). Hosts call this once and add the result to their tool list.
 *
 * Environment (from the plugin config or the process): VUTOOLKIT_OWA=0 leaves the tools out,
 * VUTOOLKIT_OWA_WRITES=0 refuses write and unknown actions in owa.call, VUTOOLKIT_OWA_TIMEZONE
 * names the Windows time zone for request times.
 */
import { ensureBrowser, resolveBrowser } from "../sso/browser-config.js";
import { seedBrowserCookies } from "../sso/cdp-driver.js";
import { configuredEmail, ensureSession } from "../sso/ensure.js";
import type { BrowserIdp } from "../sso/browser-session.js";
import { vaultStore } from "../http/with-session.js";
import { credentialEnv } from "../vault/credential-store.js";
import type { Context, Operation } from "../toolfactory/types.js";
import { cdpOwaTransport } from "./cdp-transport.js";
import { owaOperations } from "./operations.js";

const off = (value: string | undefined) => ["0", "false", "off", "no"].includes(String(value ?? "").toLowerCase());

/**
 * Mail and calendar operations that use the context of the call that needs a token: its config
 * picks the browser, the vault and the account. Returns [] when VUTOOLKIT_OWA=0.
 */
export function browserOwaOperations(env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = () => {}): Operation[] {
  if (off(env.VUTOOLKIT_OWA)) return [];
  let ctx: Context | undefined;
  const callEnv = () => ({ ...env, ...credentialEnv(ctx?.config ?? {}) });
  const cdpUrl = async () => {
    const browser = await resolveBrowser(callEnv());
    await ensureBrowser(browser);
    return browser.cdpUrl;
  };
  const transport = cdpOwaTransport({
    cdpUrl,
    email: () => configuredEmail(callEnv()),
    log,
    async reload(force: BrowserIdp[]) {
      if (!ctx) return;
      const store = vaultStore(ctx);
      const url = await cdpUrl();
      for (const idp of ["vanderbilt", "microsoft"] as const) {
        try {
          await ensureSession(idp, store, { env: callEnv(), ...(force.includes(idp) ? { forceRefresh: true } : {}) });
        } catch (error) {
          log(`owa: ${idp} session unavailable (${(error as { code?: string })?.code ?? (error as Error)?.name ?? "error"})`);
        }
        const cookies = store.cookies(idp);
        if (cookies.length) await seedBrowserCookies(url, cookies);
      }
    },
  });
  const writes = !off(env.VUTOOLKIT_OWA_WRITES ?? "1");
  return owaOperations({ transport, writes, timeZone: env.VUTOOLKIT_OWA_TIMEZONE || undefined }).map((op) => ({
    ...op,
    // Like sessions.ensure: the token comes from the vault's Vanderbilt and Microsoft sessions.
    requires: [...new Set([...(op.requires ?? []), "secret" as const])],
    handler: (input: Parameters<Operation["handler"]>[0], context: Context) => {
      ctx = context;
      return op.handler(input, context);
    },
  }));
}
