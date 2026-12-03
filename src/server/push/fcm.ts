import { createSign } from "node:crypto";
import { z } from "zod";

/*
 * Firebase Cloud Messaging, HTTP v1, over plain fetch (Day 36). Like Google
 * Calendar (Day 15): no SDK. `firebase-admin` is a large package for what is
 * two HTTP calls, and a plain client is easy to point at a fake in E2E.
 *
 *   1. Our service account proves who we are: a JWT signed with its private
 *      key (RS256), swapped at Google's token endpoint for an access token
 *      (an hour long, cached until 5 minutes before it ends).
 *   2. POST /v1/projects/{project}/messages:send, one message per device.
 *
 * Phones are addressed by their Firebase Installation ID (FID): the message's `fid`
 * field. FCM's older registration tokens (`token`) are deprecated; firebase_messaging
 * 17 registers with FIDs (Day 36 story 7).
 *
 * Errors are sorted by what to do next, not by status code alone:
 *   unregistered  the app was uninstalled, or its FID was replaced: delete the device
 *   retry         429, 5xx, or our access token refused once: try again later
 *   rejected      anything else (a bad payload, a FID for another project): report, don't retry
 */

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const serviceAccountSchema = z.object({
  project_id: z.string().min(1),
  client_email: z.email(),
  private_key: z.string().includes("PRIVATE KEY"),
  private_key_id: z.string().optional(),
  token_uri: z.url().default("https://oauth2.googleapis.com/token"),
});

export type ServiceAccount = z.infer<typeof serviceAccountSchema>;

/**
 * FCM_SERVICE_ACCOUNT holds the JSON key Firebase gives you, base64-encoded
 * (one line, so Vercel's env field and .env files keep it intact). Plain JSON
 * is accepted too. Throws on anything else: a broken key should fail at
 * startup, not on the first booking.
 */
export function parseServiceAccount(value: string): ServiceAccount {
  const text = value.trim().startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("FCM_SERVICE_ACCOUNT isn't JSON or base64-encoded JSON");
  }
  const parsed = serviceAccountSchema.safeParse(json);
  if (!parsed.success)
    throw new Error("FCM_SERVICE_ACCOUNT is missing project_id, client_email or private_key");
  return parsed.data;
}

export type PushMessage = {
  /** The phone's Firebase Installation ID. */
  fid: string;
  title: string;
  body: string;
  /** Read by the app when the notification is tapped (strings only: FCM's rule). */
  data: Record<string, string>;
  /**
   * Android's notification tag: a second notification with the same tag
   * REPLACES the first on the phone. FCM has no idempotency key, so a retried
   * job step that sends again shows one notification, not two.
   */
  tag: string;
};

export type SendResult =
  { ok: true } | { ok: false; kind: "unregistered" | "retry" | "rejected"; status: number; reason: string };

export type FcmOptions = {
  account: ServiceAccount;
  /** https://fcm.googleapis.com; E2E points it at a fake. */
  apiUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
};

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A JWT for Google's token endpoint ("JWT bearer" grant), signed with the service account's key. */
export function signAssertion(account: ServiceAccount, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    ...(account.private_key_id ? { kid: account.private_key_id } : {}),
  };
  const claims = {
    iss: account.client_email,
    scope: FCM_SCOPE,
    aud: account.token_uri,
    iat,
    exp: iat + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key);
  return `${unsigned}.${b64url(signature)}`;
}

type GoogleError = {
  error?: { status?: string; details?: { "@type"?: string; errorCode?: string; reason?: string }[] };
};

/** Words Google uses for codes and reasons (PERMISSION_DENIED, SERVICE_DISABLED): anything else isn't reported. */
const CODE_WORD = /^[A-Z][A-Z0-9_]*$/;

/** The FcmError code inside Google's error body (UNREGISTERED, INVALID_ARGUMENT, …), if any. */
function fcmErrorCode(body: unknown): string | undefined {
  return (body as GoogleError)?.error?.details?.find((d) => typeof d.errorCode === "string")?.errorCode;
}

/** Google's status word (PERMISSION_DENIED, …): what a report names when there's no FCM code. */
function googleStatus(body: unknown): string | undefined {
  const status = (body as GoogleError)?.error?.status;
  return typeof status === "string" && CODE_WORD.test(status) ? status : undefined;
}

/**
 * Day 38: WHY Google refused, from the error's ErrorInfo detail: SERVICE_DISABLED (the FCM API is off),
 * IAM_PERMISSION_DENIED (the service account lacks the role), API_KEY_… and so on. PERMISSION_DENIED alone covers
 * all of them; Day 36 story 11 had two different causes behind the same word.
 */
function googleReason(body: unknown): string | undefined {
  const info = (body as GoogleError)?.error?.details?.find((d) =>
    d["@type"]?.endsWith("/google.rpc.ErrorInfo"),
  );
  return typeof info?.reason === "string" && CODE_WORD.test(info.reason) ? info.reason : undefined;
}

export function createFcm(options: FcmOptions) {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const { account } = options;
  let cached: { token: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (cached && cached.expiresAt - 5 * 60_000 > now().getTime()) return cached.token;
    const res = await doFetch(account.token_uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: signAssertion(account, now()),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // A wrong or deleted key is permanent, but the step's retries end and report it (onFailure).
      throw new Error(`FCM: Google's token endpoint answered ${res.status}`);
    }
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("FCM: no access_token in Google's answer");
    cached = { token: body.access_token, expiresAt: now().getTime() + (body.expires_in ?? 3600) * 1000 };
    return cached.token;
  }

  async function post(message: PushMessage): Promise<Response> {
    const token = await accessToken();
    return doFetch(`${options.apiUrl}/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          fid: message.fid,
          notification: { title: message.title, body: message.body },
          data: message.data,
          android: {
            // High: shown at once even when the phone is idle (a new booking is time-sensitive).
            priority: "high",
            notification: { tag: message.tag },
          },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  }

  return {
    async send(message: PushMessage): Promise<SendResult> {
      let res: Response;
      try {
        res = await post(message);
        if (res.status === 401) {
          // Our access token was refused (revoked, or the clock drifted): fetch a new one, once.
          cached = null;
          res = await post(message);
        }
      } catch (error) {
        // No answer (timeout, DNS) or the token endpoint failed: worth another try later.
        return {
          ok: false,
          kind: "retry",
          status: 0,
          reason: error instanceof Error ? error.message : "network",
        };
      }
      if (res.ok) return { ok: true };
      const body: unknown = await res.json().catch(() => null);
      const code = fcmErrorCode(body);
      // Codes only, never Google's message (it can quote the request): "PERMISSION_DENIED: SERVICE_DISABLED".
      const what = code ?? googleStatus(body) ?? `HTTP ${res.status}`;
      const why = googleReason(body);
      const reason = why && why !== what ? `${what}: ${why}` : what;
      // The FID no longer reaches an app: uninstalled, data cleared, or from another Firebase project.
      if (code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH" || res.status === 404) {
        return { ok: false, kind: "unregistered", status: res.status, reason };
      }
      if (res.status === 429 || res.status >= 500 || code === "UNAVAILABLE" || code === "INTERNAL") {
        return { ok: false, kind: "retry", status: res.status, reason };
      }
      return { ok: false, kind: "rejected", status: res.status, reason };
    },
  };
}

export type Fcm = ReturnType<typeof createFcm>;
