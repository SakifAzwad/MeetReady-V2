import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chooseTime, fillDetails, guestEmail } from "./support/booking";
import { BASE_URL } from "./support/config";
import { expect, fakeFcm, randomIp, test, waitForEmails } from "./fixtures";

/*
 * Day 33: the REST API the way the mobile app will use it, against the
 * production build: the app's client (registered by migration 0017, nothing
 * seeded here), the host's consent in a real browser, PKCE, then the API with
 * the token. A cancel through the API runs the same background job as the
 * dashboard's (the guest is emailed). Disconnect on the dashboard stops the
 * app at once.
 *
 * Day 36: the phone registers for push notifications; a guest's booking
 * reaches it (through the fake FCM) with nothing the guest wrote; the host's
 * own cancel from the app doesn't; Disconnect deletes the phone.
 *
 * The app's redirect is a private-use scheme (io.github.sakifazwad.meetready:)
 * that a browser can't open; the code is read from the consent answer instead,
 * as the system browser would hand it to the app. Consent happens in a tab of
 * its own that's closed afterwards, like the app's browser tab: Chrome holds
 * its tab on an "open this app?" prompt for the unknown scheme, and clicks in
 * that tab stop working (Day 33 story).
 */

const CLIENT_ID = "meetready-mobile";
const REDIRECT = "io.github.sakifazwad.meetready:/oauth/callback";
const RESOURCE = "urn:meetready:api";
const API = `${BASE_URL}/api/v1`;
const b64url = (buf: Buffer) => buf.toString("base64url");

async function tokenRequest(form: Record<string, string>) {
  const res = await fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "x-forwarded-for": randomIp() },
    body: new URLSearchParams(form),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

const call = (token: string, path: string, init: RequestInit = {}) =>
  fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "x-forwarded-for": randomIp(), ...init.headers },
  });

test("the mobile app signs in, reads the agenda, gets notified, cancels a meeting, and stops when disconnected", async ({
  host,
  hostPage,
  newGuest,
  db,
}) => {
  // A booking to find: a guest books on the public page.
  const guest = await newGuest();
  const email = guestEmail("Ada");
  await chooseTime(guest, host);
  await fillDetails(guest, "Ada Lovelace", email);
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: /^You're booked/ })).toBeVisible();
  await waitForEmails(email, 1);

  // ── Sign-in: authorize → consent (our own app, said so) → code ───────────────
  const verifier = b64url(randomBytes(32));
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: "bookings:read bookings:write offline_access",
    state: "app-state",
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const signIn = await hostPage.context().newPage(); // the system browser's tab (signed in, same cookies)
  await signIn.goto(`/api/auth/oauth2/authorize?${params}`);
  await expect(
    signIn.getByRole("heading", { name: "MeetReady app wants to use your MeetReady account" }),
  ).toBeVisible();
  await expect(signIn.getByText("MeetReady's own app, for your phone.")).toBeVisible();
  await expect(signIn.getByText(/stays between your phone and MeetReady/)).toBeVisible();
  const consented = signIn.waitForResponse(
    (r) => r.url().endsWith("/api/auth/oauth2/consent") && r.request().method() === "POST",
  );
  await signIn.getByRole("button", { name: "Allow MeetReady app" }).click();
  const answer = (await (await consented).json()) as { url?: string; redirect_uri?: string };
  const appUrl = answer.url ?? answer.redirect_uri ?? "";
  // Chrome on Android won't hand a page to an app from script after a fetch;
  // a tap on this link always does (Day 34 story 7).
  await expect(signIn.getByRole("link", { name: "Open the MeetReady app" })).toHaveAttribute("href", appUrl);
  await signIn.close(); // the app takes over from here
  const back = new URL(appUrl);
  expect(`${back.protocol}${back.pathname}`).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("app-state");

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code: back.searchParams.get("code")!,
    redirect_uri: REDIRECT,
    client_id: CLIENT_ID,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  expect(tokens.status).toBe(200);
  const token = tokens.body.access_token!;

  // ── Reading ──────────────────────────────────────────────────────────────────
  const me = await call(token, "/me");
  expect(me.status).toBe(200);
  expect(me.headers.get("cache-control")).toBe("no-store");
  expect(await me.json()).toMatchObject({ id: host.id, username: host.username });

  const from = new Date();
  const to = new Date(from.getTime() + 42 * 24 * 60 * 60_000);
  const list = await call(token, `/bookings?from=${from.toISOString()}&to=${to.toISOString()}`);
  const { bookings } = (await list.json()) as { bookings: { id: string; guest: { email: string } }[] };
  expect(bookings).toHaveLength(1);
  expect(bookings[0]!.guest.email).toBe(email);
  const id = bookings[0]!.id;

  // No token: 401 with an RFC 6750 challenge, as problem+json.
  const anonymous = await fetch(`${API}/me`, { headers: { "x-forwarded-for": randomIp() } });
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get("www-authenticate")).toBe('Bearer realm="MeetReady"');
  expect(anonymous.headers.get("content-type")).toBe("application/problem+json");

  // ── Day 36: push notifications ────────────────────────────────────────────────
  const installId = randomUUID();
  const fid = fakeFcm.fid();
  const registered = await call(token, `/devices/${installId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fid }),
  });
  expect(registered.status).toBe(200);
  expect(await registered.json()).toMatchObject({ installId });

  // A second guest books, with notes: the phone hears who and when, never what they wrote.
  const second = await newGuest();
  const graceEmail = guestEmail("Grace");
  await chooseTime(second, host);
  await fillDetails(second, "Grace Hopper", graceEmail);
  await second.getByLabel(/Anything to share/).fill("Private: our Q1 numbers");
  await second.getByRole("button", { name: "Confirm booking" }).click();
  await expect(second.getByRole("heading", { name: /^You're booked/ })).toBeVisible();
  const [push] = await fakeFcm.waitFor(fid, 1);
  expect(push!.notification.title).toBe("New booking: Intro call");
  // The host works in Dhaka; the time is on their clock.
  expect(push!.notification.body).toMatch(/^Grace Hopper, \w{3} \d{1,2} \w{3}, \d{1,2}:\d{2}\s[AP]M$/);
  expect(push!.android.notification.tag).toBe(`booking-${push!.data.bookingId}-0`);
  expect(JSON.stringify(push)).not.toContain("Q1");
  // The tap opens the booking: the id in the notification is one the app can read.
  const opened = await call(token, `/bookings/${push!.data.bookingId}`);
  expect(await opened.json()).toMatchObject({ guest: { email: graceEmail } });

  // ── Cancel: the guest is told (the dashboard's job), and a repeat is harmless ──
  const cancelled = await call(token, `/bookings/${id}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Something came up" }),
  });
  expect(cancelled.status).toBe(200);
  expect(await cancelled.json()).toMatchObject({
    status: "cancelled",
    cancellationReason: "Something came up",
  });
  const [, cancelEmail] = await waitForEmails(email, 2);
  expect(cancelEmail!.html).toContain("Something came up");
  expect((await call(token, `/bookings/${id}/cancel`, { method: "POST" })).status).toBe(200);
  // The host cancelled on this phone: the phone isn't told about its own change (the job ran: the email came).
  expect(await fakeFcm.messages(fid)).toHaveLength(1);

  // ── Disconnect on the dashboard: the app stops at once, token still in date ──
  await hostPage.goto("/dashboard");
  const connected = hostPage.getByRole("list", { name: "Connected apps" });
  await expect(connected.getByRole("listitem")).toHaveCount(1);
  await expect(connected).toContainText("MeetReady app (on your phone)");
  await connected.getByRole("button", { name: "Disconnect" }).click();
  await connected.getByRole("button", { name: "Disconnect" }).click(); // confirm
  await expect(hostPage.getByText("No app connected yet.")).toBeVisible();
  // Day 36: and its phone gets no more notifications.
  const devices = await db.query("select 1 from push_devices where user_id = $1", [host.id]);
  expect(devices.rowCount).toBe(0);

  const after = await call(token, "/me");
  expect(after.status).toBe(401);
  expect(((await after.json()) as { detail: string }).detail).toMatch(/disconnected/);
  // The refresh token was revoked too: signing in again is the only way back.
  const refresh = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: tokens.body.refresh_token!,
    client_id: CLIENT_ID,
    resource: RESOURCE,
  });
  expect(refresh.status).toBe(400);
});
