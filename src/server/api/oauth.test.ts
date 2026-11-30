import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { oauthClient, oauthClientResource } from "@/db/schema";
import type { Database } from "@/db/types";
import { API_RESOURCE, MOBILE_CLIENT } from "@/lib/api";
import { mcpUrl } from "@/lib/mcp";
import { createAuth, type Auth } from "@/server/auth/config";
import { createTestDb } from "@/test/db";
import { createVerifier } from "./verify";

/*
 * Day 33: the mobile app's sign-in, all of it, in-process on the real Better
 * Auth and our migrated schema: authorize → consent → code → tokens → refresh,
 * then our verifier on the token. What it proves:
 *  - migration 0017's client and resource are what Better Auth needs (a
 *    private-use scheme redirect, PKCE, the API resource);
 *  - the token's audience is the API's, so the MCP route would refuse it, and
 *    an MCP-only client (Claude) can't get an API token at all;
 *  - our verifier accepts it, and refuses the MCP token and a wrong issuer.
 */

const BASE = "http://localhost:3000";
const SCOPES = "bookings:read bookings:write offline_access";
const b64url = (b: Buffer) => b.toString("base64url");

let db: Database;
let auth: Auth;
let cookie: string;

beforeAll(async () => {
  db = await createTestDb();
  auth = createAuth(db, {
    baseURL: BASE,
    secret: "test-secret-test-secret-test-secret-1234",
    emailAndPassword: { enabled: true },
  });
  const { headers } = await auth.api.signUpEmail({
    body: { name: "Sakif", email: "sakif@example.com", password: "correct-horse-battery" },
    returnHeaders: true,
  });
  cookie = headers.get("set-cookie")!;
}, 30_000);

const get = (path: string) => auth.handler(new Request(`${BASE}${path}`, { headers: { cookie } }));

/** Authorize → (signed in) consent page → Allow. Returns the redirect back to the app. */
async function signIn(clientId: string, resource: string, redirectUri: string) {
  const verifier = b64url(randomBytes(32));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES,
    state: "s1",
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    resource,
  });
  const authorize = await get(`/api/auth/oauth2/authorize?${params}`);
  const location = new URL(authorize.headers.get("location") ?? "", BASE);
  return { authorize, location, verifier };
}

/** Allow on the consent page; once allowed, Better Auth skips the page and `location` is already the app's. */
async function consent(location: URL) {
  if (location.pathname !== "/oauth/consent") return location;
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: location.search.slice(1) }),
    }),
  );
  const body = (await res.json()) as { url?: string; redirect_uri?: string };
  return new URL(body.url ?? body.redirect_uri ?? "");
}

const token = async (form: Record<string, string>) => {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, string> };
};

describe("the mobile app's sign-in (Day 33)", () => {
  it("migration 0017 registered the app exactly as src/lib/api.ts says, linked to the API only", async () => {
    const [client] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, MOBILE_CLIENT.id));
    expect(client).toMatchObject({
      name: MOBILE_CLIENT.name,
      redirectUris: [MOBILE_CLIENT.redirectUri],
      tokenEndpointAuthMethod: "none",
      clientSecret: null,
      requirePKCE: true,
      grantTypes: ["authorization_code", "refresh_token"],
    });
    const links = await db
      .select({ resource: oauthClientResource.resourceId })
      .from(oauthClientResource)
      .where(eq(oauthClientResource.clientId, MOBILE_CLIENT.id));
    expect(links.map((l) => l.resource)).toEqual([API_RESOURCE]);
  });

  it("signs in with PKCE and gets API tokens (aud = the API) and a refresh token that rotates", async () => {
    const { location, verifier } = await signIn(MOBILE_CLIENT.id, API_RESOURCE, MOBILE_CLIENT.redirectUri);
    expect(location.pathname).toBe("/oauth/consent"); // our own app still asks once (Disconnect needs it)
    const back = await consent(location);
    expect(`${back.protocol}${back.pathname}`).toBe(MOBILE_CLIENT.redirectUri);

    const tokens = await token({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: MOBILE_CLIENT.redirectUri,
      client_id: MOBILE_CLIENT.id,
      code_verifier: verifier,
      resource: API_RESOURCE,
    });
    expect(tokens.status).toBe(200);
    expect(tokens.body.refresh_token).toBeTruthy();

    const verify = createVerifier(auth);
    const claims = await verify(
      new Request(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${tokens.body.access_token}` } }),
    );
    expect(claims.ok).toBe(true);
    if (claims.ok) expect(claims.caller).toMatchObject({ clientId: MOBILE_CLIENT.id });

    // A refresh gives a new pair; the old refresh token is dead at once (reuse interval 0).
    const refresh = { grant_type: "refresh_token", client_id: MOBILE_CLIENT.id, resource: API_RESOURCE };
    const next = await token({ ...refresh, refresh_token: tokens.body.refresh_token! });
    expect(next.status).toBe(200);
    expect(next.body.refresh_token).not.toBe(tokens.body.refresh_token);
    expect((await token({ ...refresh, refresh_token: tokens.body.refresh_token! })).status).toBe(400);
  }, 30_000);

  it("without `resource`, the app gets no token this API accepts (the docs say it's required)", async () => {
    const verifier = b64url(randomBytes(32));
    const params = new URLSearchParams({
      response_type: "code",
      client_id: MOBILE_CLIENT.id,
      redirect_uri: MOBILE_CLIENT.redirectUri,
      scope: SCOPES,
      state: "s2",
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    });
    const authorize = await get(`/api/auth/oauth2/authorize?${params}`);
    const back = await consent(new URL(authorize.headers.get("location") ?? "", BASE));
    const tokens = await token({
      grant_type: "authorization_code",
      code: back.searchParams.get("code") ?? "",
      redirect_uri: MOBILE_CLIENT.redirectUri,
      client_id: MOBILE_CLIENT.id,
      code_verifier: verifier,
    });
    // Better Auth still issues a token (for no API in particular), and this API refuses it: a client that
    // forgets `resource` gets 401s, never data. Day 34's app must send it on all three requests.
    expect(tokens.status).toBe(200);
    const result = await createVerifier(auth)(
      new Request(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${tokens.body.access_token}` } }),
    );
    expect(result).toMatchObject({ ok: false, error: "invalid_token" });
  }, 30_000);

  it("refuses a redirect the app didn't register, and the app can't ask for an MCP token", async () => {
    const elsewhere = await signIn(MOBILE_CLIENT.id, API_RESOURCE, "https://evil.example/callback");
    expect(elsewhere.location.pathname).not.toBe("/oauth/consent");
    expect(elsewhere.location.origin).not.toBe("https://evil.example");

    const mcp = await signIn(MOBILE_CLIENT.id, mcpUrl(BASE), MOBILE_CLIENT.redirectUri);
    expect(mcp.location.searchParams.get("error")).toBe("invalid_target");
  }, 30_000);

  it("an assistant linked to MCP only can't ask for an API token", async () => {
    await get("/.well-known/oauth-protected-resource/api/mcp"); // the MCP resource row exists once the server has run
    const id = "assistant-test";
    const callback = "https://assistant.example/callback";
    await db.insert(oauthClient).values({
      id: `c_${id}`,
      clientId: id,
      name: "An assistant",
      redirectUris: [callback],
      tokenEndpointAuthMethod: "none",
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      requirePKCE: true,
      scopes: SCOPES.split(" "),
    });
    await db.insert(oauthClientResource).values({ id: `cr_${id}`, clientId: id, resourceId: mcpUrl(BASE) });
    const { location } = await signIn(id, API_RESOURCE, callback);
    expect(location.searchParams.get("error")).toBe("invalid_target");

    // Its own MCP token, presented to the API: same keys, same issuer, wrong audience.
    const mcp = await signIn(id, mcpUrl(BASE), callback);
    const back = await consent(mcp.location);
    const tokens = await token({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: callback,
      client_id: id,
      code_verifier: mcp.verifier,
      resource: mcpUrl(BASE),
    });
    expect(tokens.status).toBe(200);
    const asApi = await createVerifier(auth)(
      new Request(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${tokens.body.access_token}` } }),
    );
    expect(asApi).toMatchObject({ ok: false, error: "invalid_token" });
  }, 30_000);

  it("another deployment (another issuer) refuses the app's token", async () => {
    const { location, verifier } = await signIn(MOBILE_CLIENT.id, API_RESOURCE, MOBILE_CLIENT.redirectUri);
    const back = await consent(location);
    const tokens = await token({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: MOBILE_CLIENT.redirectUri,
      client_id: MOBILE_CLIENT.id,
      code_verifier: verifier,
      resource: API_RESOURCE,
    });
    const request = () =>
      new Request(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${tokens.body.access_token}` } });
    // A preview's database starts as a copy of production's (Neon branch), signing keys included: only the
    // issuer tells the two apart, and the URN audience is the same in both. This is the check that matters.
    const preview = createAuth(db, {
      baseURL: "https://meetreadyv2-git-x.vercel.app",
      secret: "test-secret-test-secret-test-secret-1234",
    });
    expect(await createVerifier(preview)(request())).toMatchObject({ ok: false, error: "invalid_token" });
    expect(await createVerifier(auth)(request())).toMatchObject({ ok: true });
    expect(await createVerifier(auth)(new Request(`${BASE}/api/v1/me`))).toMatchObject({
      ok: false,
      error: "missing_token",
    });
  }, 30_000);
});
