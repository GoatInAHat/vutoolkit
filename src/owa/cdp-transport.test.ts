import { describe, expect, it, vi } from "vitest";
import { cdpOwaTransport, tokenFromRequest } from "./cdp-transport.js";
import type { CdpTab } from "../sso/cdp-driver.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp: number) => `${b64({ alg: "none" })}.${b64({ exp })}.sig`;
const later = () => Math.floor(Date.now() / 1000) + 3600;
const SERVICE = "https://outlook.cloud.microsoft/owa/service.svc?action=FindItem&app=Mail";

describe("tokenFromRequest", () => {
  it("reads Outlook's bearer token and routing hint from its service request", () => {
    const token = jwt(later());
    const t = tokenFromRequest(SERVICE, { Authorization: `Bearer ${token}`, "X-AnchorMailbox": "PUID:1@tenant" }, 1000);
    expect(t).toMatchObject({ token, origin: "https://outlook.cloud.microsoft", anchorMailbox: "PUID:1@tenant", capturedAt: 1000 });
    expect(t!.expiresAt).toBe(later() * 1000);
  });
  it("ignores other hosts, other paths and non-bearer headers", () => {
    const auth = { authorization: `Bearer ${jwt(later())}` };
    expect(tokenFromRequest("https://evil.example/owa/service.svc", auth)).toBeUndefined();
    expect(tokenFromRequest("https://outlook.cloud.microsoft/mail/", auth)).toBeUndefined();
    expect(tokenFromRequest(SERVICE, { authorization: "Basic abc" })).toBeUndefined();
  });
});

/** A fake tab: Outlook sends its startup data and one service request once navigated. */
function fakeTab(opts: { token?: string; mailbox?: string; landAt?: string; bodyDelayMs?: number }) {
  const listeners: Array<(method: string, params: Record<string, unknown>) => void> = [];
  const listener = (method: string, params: Record<string, unknown>) => { for (const l of listeners) l(method, params); };
  let url = "about:blank";
  const tab: CdpTab = {
    tabId: "t1",
    onEvent: (l) => { listeners.push(l); },
    evaluate: async (expression) => (expression.includes("readyState") ? "complete" : { url, title: "Mail - Student - Outlook" }),
    send: (async (method: string, params?: Record<string, unknown>) => {
      if (method === "Page.navigate") {
        url = opts.landAt ?? String(params?.url);
        if (opts.mailbox) {
          listener("Network.responseReceived", { requestId: "s", response: { url: "https://outlook.cloud.microsoft/owa/startupdata.ashx", status: 200 } });
          listener("Network.loadingFinished", { requestId: "s" });
        }
        if (opts.token) listener("Network.requestWillBeSent", { requestId: "r", request: { url: SERVICE, headers: { authorization: `Bearer ${opts.token}` } } });
        return {};
      }
      if (method === "Network.getResponseBody") {
        if (opts.bodyDelayMs) await new Promise((r) => setTimeout(r, opts.bodyDelayMs));
        return { base64Encoded: false, body: JSON.stringify({ owaUserConfig: { SessionSettings: { UserPrincipalName: opts.mailbox } } }) };
      }
      return {};
    }) as CdpTab["send"],
  };
  return tab;
}

function transport(tab: CdpTab, extra: Partial<Parameters<typeof cdpOwaTransport>[0]> = {}) {
  const openTab = vi.fn(async (_url: string, _start: string, fn: (t: CdpTab) => Promise<unknown>) => fn(tab)) as never;
  const t = cdpOwaTransport({ cdpUrl: async () => "http://127.0.0.1:18800", email: () => "student@vanderbilt.edu", reload: async () => {}, openTab, waitMs: 1500, ...extra });
  return { t, openTab: openTab as unknown as ReturnType<typeof vi.fn> };
}

describe("cdpOwaTransport", () => {
  it("opens Outlook in a background tab once and reuses the token", async () => {
    const token = jwt(later());
    const { t, openTab } = transport(fakeTab({ token, mailbox: "student@vanderbilt.edu" }));
    expect((await t.token(false)).token).toBe(token);
    expect((await t.token(false)).token).toBe(token);
    expect(openTab).toHaveBeenCalledTimes(1);
  });
  it("opens Outlook again when a fresh token is asked for", async () => {
    const { t, openTab } = transport(fakeTab({ token: jwt(later()), mailbox: "student@vanderbilt.edu" }));
    await t.token(false);
    await new Promise((r) => setTimeout(r, 5));
    await t.token(true);
    expect(openTab).toHaveBeenCalledTimes(2);
  });
  it("refuses another account's mailbox", async () => {
    const { t } = transport(fakeTab({ token: jwt(later()), mailbox: "someone@else.edu" }));
    await expect(t.token(false)).rejects.toMatchObject({ code: "OUTLOOK_ACCOUNT_MISMATCH" });
  });
  it("refuses the token when Outlook never confirms whose mailbox it is", async () => {
    const { t } = transport(fakeTab({ token: jwt(later()) }));
    await expect(t.token(false)).rejects.toMatchObject({ code: "OWA_ACCOUNT_UNCONFIRMED" });
  }, 10_000);
  it("waits for startup data that arrives after the token", async () => {
    const token = jwt(later());
    const { t } = transport(fakeTab({ token, mailbox: "student@vanderbilt.edu", bodyDelayMs: 800 }));
    expect((await t.token(false)).token).toBe(token);
  }, 10_000);
  it("says where the browser ended when Outlook sent no token", async () => {
    const { t } = transport(fakeTab({ landAt: "https://outlook.cloud.microsoft/mail/" }));
    await expect(t.token(false)).rejects.toMatchObject({ code: "OWA_NO_TOKEN" });
  }, 10_000);
});
