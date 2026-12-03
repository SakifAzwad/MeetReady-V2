import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFcm, FCM_SCOPE, parseServiceAccount, signAssertion, type PushMessage } from "./fcm";

/*
 * Day 36: the FCM client over a fake fetch. Google's two endpoints are faked;
 * the JWT is checked with the key's PUBLIC half, independently of the code that
 * signed it.
 */

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ACCOUNT = {
  project_id: "meetready-test",
  client_email: "push@meetready-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  private_key_id: "key-1",
  token_uri: "https://oauth2.test/token",
};
const NOW = new Date("2026-12-01T09:00:00Z");
const MESSAGE: PushMessage = {
  fid: "fid-1",
  title: "New booking: Intro call",
  body: "Ada Lovelace, Tue 1 Dec, 3:00 PM",
  data: { bookingId: "b1", change: "created" },
  tag: "booking-b1-0",
};

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString()) as Record<string, unknown>;

type Answer = { status: number; body?: unknown };

/** Google, faked: the token endpoint hands out "access-1", "access-2"…; FCM answers from `fcm`. */
function google(fcm: (call: number) => Answer) {
  let tokens = 0;
  let sends = 0;
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    if (String(url) === ACCOUNT.token_uri) {
      tokens++;
      return Response.json({ access_token: `access-${tokens}`, expires_in: 3600 });
    }
    const answer = fcm(++sends);
    return new Response(answer.body === undefined ? "{}" : JSON.stringify(answer.body), {
      status: answer.status,
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, tokenCalls: () => tokens };
}

const fcmError = (status: number, errorCode: string) => ({
  status,
  body: {
    error: {
      code: status,
      message: "Requested entity was not found.",
      status: "NOT_FOUND",
      details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }],
    },
  },
});

describe("the service account key (Day 36)", () => {
  it("reads the key base64-encoded (Vercel's one line) or as plain JSON, and fills Google's token URL", () => {
    const withoutTokenUri = { ...ACCOUNT, token_uri: undefined }; // dropped by JSON.stringify
    const b64 = Buffer.from(JSON.stringify(withoutTokenUri)).toString("base64");
    expect(parseServiceAccount(b64)).toMatchObject({
      project_id: "meetready-test",
      token_uri: "https://oauth2.googleapis.com/token",
    });
    expect(parseServiceAccount(JSON.stringify(ACCOUNT)).client_email).toBe(ACCOUNT.client_email);
  });

  it("fails loudly on a broken key, naming what's wrong but never echoing it", () => {
    expect(() => parseServiceAccount("not base64 json")).toThrow(/isn't JSON/);
    expect(() => parseServiceAccount(JSON.stringify({ project_id: "x" }))).toThrow(/missing/);
    try {
      parseServiceAccount(JSON.stringify({ ...ACCOUNT, client_email: "nope" }));
    } catch (error) {
      expect(String(error)).not.toContain("PRIVATE KEY");
    }
  });

  it("signs an RS256 assertion for the messaging scope, valid for an hour, that the public key verifies", () => {
    const jwt = signAssertion(ACCOUNT, NOW);
    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT", kid: "key-1" });
    const iat = NOW.getTime() / 1000;
    expect(decode(claims)).toEqual({
      iss: ACCOUNT.client_email,
      scope: FCM_SCOPE,
      aud: ACCOUNT.token_uri,
      iat,
      exp: iat + 3600,
    });
    const ok = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, "base64url"));
    expect(ok).toBe(true);
  });
});

describe("sending (Day 36)", () => {
  const make = (g: ReturnType<typeof google>, now = () => NOW) =>
    createFcm({ account: ACCOUNT, apiUrl: "https://fcm.test", fetch: g.fetch, now });

  it("posts one message: the text, the booking id, Android's tag and high priority", async () => {
    const g = google(() => ({ status: 200, body: { name: "projects/meetready-test/messages/1" } }));
    expect(await make(g).send(MESSAGE)).toEqual({ ok: true });

    const send = g.calls.find((c) => c.url.startsWith("https://fcm.test"))!;
    expect(send.url).toBe("https://fcm.test/v1/projects/meetready-test/messages:send");
    expect((send.init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
    expect(JSON.parse(send.init.body as string)).toEqual({
      message: {
        fid: "fid-1",
        notification: { title: MESSAGE.title, body: MESSAGE.body },
        data: { bookingId: "b1", change: "created" },
        android: { priority: "high", notification: { tag: "booking-b1-0" } },
      },
    });
  });

  it("keeps the access token for the hour, and gets a new one 5 minutes before it ends", async () => {
    const g = google(() => ({ status: 200 }));
    let now = NOW;
    const fcm = make(g, () => now);
    await fcm.send(MESSAGE);
    now = new Date(NOW.getTime() + 54 * 60_000);
    await fcm.send(MESSAGE);
    expect(g.tokenCalls()).toBe(1);
    now = new Date(NOW.getTime() + 56 * 60_000);
    await fcm.send(MESSAGE);
    expect(g.tokenCalls()).toBe(2);
  });

  it("a refused access token is replaced once, then the message goes", async () => {
    const g = google((call) => (call === 1 ? { status: 401 } : { status: 200 }));
    expect(await make(g).send(MESSAGE)).toEqual({ ok: true });
    expect(g.tokenCalls()).toBe(2);
  });

  it("sorts failures by what to do: forget the device, retry later, or report", async () => {
    const outcome = async (answer: Answer) => make(google(() => answer)).send(MESSAGE);

    expect(await outcome(fcmError(404, "UNREGISTERED"))).toMatchObject({ ok: false, kind: "unregistered" });
    expect(await outcome(fcmError(403, "SENDER_ID_MISMATCH"))).toMatchObject({ kind: "unregistered" });
    expect(await outcome(fcmError(429, "QUOTA_EXCEEDED"))).toMatchObject({ kind: "retry" });
    expect(await outcome({ status: 503 })).toMatchObject({ kind: "retry", reason: "HTTP 503" });
    expect(await outcome(fcmError(400, "INVALID_ARGUMENT"))).toMatchObject({
      kind: "rejected",
      reason: "INVALID_ARGUMENT",
    });
    // A missing role: no FCM code, so Google's status word names it (the runbook's troubleshooting).
    const denied = { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "…" } } };
    expect(await outcome(denied)).toMatchObject({ kind: "rejected", reason: "PERMISSION_DENIED" });
  });

  it("names Google's reason behind a refusal, and never its message (Day 38)", async () => {
    const outcome = async (answer: Answer) => make(google(() => answer)).send(MESSAGE);
    // Google's shape for an API that's switched off, and for a service account without the role.
    const refused = (reason: string) => ({
      status: 403,
      body: {
        error: {
          code: 403,
          status: "PERMISSION_DENIED",
          message:
            "Firebase Cloud Messaging API has not been used in project 817153536309 before or it is disabled.",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason,
              domain: "googleapis.com",
              metadata: { service: "fcm.googleapis.com", consumer: "projects/817153536309" },
            },
          ],
        },
      },
    });
    expect(await outcome(refused("SERVICE_DISABLED"))).toMatchObject({
      kind: "rejected",
      reason: "PERMISSION_DENIED: SERVICE_DISABLED",
    });
    expect(await outcome(refused("IAM_PERMISSION_DENIED"))).toMatchObject({
      reason: "PERMISSION_DENIED: IAM_PERMISSION_DENIED",
    });
    // Anything that isn't a plain code word is left out: a report never carries text from Google's answer.
    const odd = await outcome(refused("disabled for project 817153536309"));
    expect(odd).toMatchObject({ reason: "PERMISSION_DENIED" });
    expect(JSON.stringify(odd)).not.toContain("817153536309");
    // The FCM code still decides what to do; the reason only adds words.
    const unregistered = refused("UNREGISTERED_FID");
    unregistered.status = 404;
    expect(await outcome(unregistered)).toMatchObject({ kind: "unregistered" });
  });

  it("no answer at all (a timeout, or the token endpoint down) is worth a retry", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    const fcm = createFcm({ account: ACCOUNT, apiUrl: "https://fcm.test", fetch, now: () => NOW });
    expect(await fcm.send(MESSAGE)).toMatchObject({ ok: false, kind: "retry", reason: "fetch failed" });
  });
});
