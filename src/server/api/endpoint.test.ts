import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { bookingBriefs, bookings, pushDevices, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { MOBILE_CLIENT } from "@/lib/api";
import { APP, book, setupHost } from "@/test/booking-fixture";
import { createTestDb } from "@/test/db";
import { createApi, type EndpointDeps } from "./endpoint";
import {
  bookingListSchema,
  bookingSchema,
  deviceSchema,
  eventTypeListSchema,
  meSchema,
  problemSchema,
} from "./schemas";
import type { ApiCaller } from "./types";
import type { Verified } from "./verify";

/*
 * Day 33: the REST API over a real database (PGlite), with the token check
 * swapped for a fixed answer (the real one is tested in oauth.test.ts with
 * real tokens). Every response is also parsed with its published schema, so a
 * handler that drifts from the OpenAPI document fails here.
 */

const NOW = new Date("2026-12-01T06:00:00Z"); // 12:00 in Dhaka
const BASE = `${APP}/api/v1`;
const READ_WRITE = new Set(["bookings:read", "bookings:write"]);

let db: Database;
let verified: Verified;
let consent: boolean;
let deps: EndpointDeps;
let api: ReturnType<typeof createApi>;

const as = (userId: string, scopes: ReadonlySet<string> = READ_WRITE): Verified => ({
  ok: true,
  caller: { userId, clientId: MOBILE_CLIENT.id, scopes } satisfies ApiCaller,
});

beforeEach(async () => {
  db = await createTestDb();
  await setupHost(db);
  // Another host, with a booking of their own (for the IDOR tests).
  await db.insert(user).values({ id: "other", name: "Grace", email: "grace@example.com", timeZone: "UTC" });
  verified = as("host");
  consent = true;
  deps = {
    db,
    appUrl: APP,
    now: () => NOW,
    verify: async () => verified,
    hasConsent: async () => consent,
    limit: async () => ({ ok: true }),
    onChanged: vi.fn(),
    report: vi.fn(),
  };
  api = createApi(deps);
}, 30_000);

const get = (path: string) => new Request(`${BASE}${path}`);
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (path: string, body?: string) => new Request(`${BASE}${path}`, { method: "POST", body });
const at = (iso: string) => new Date(iso);

async function problemOf(res: Response) {
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  return problemSchema.parse(await res.json());
}

describe("the checks before any handler runs", () => {
  it("no token: 401 missing_token, a bare Bearer challenge, nothing cached", async () => {
    verified = { ok: false, error: "missing_token", detail: "Sign in." };
    const res = await api.me(get("/me"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="MeetReady"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await problemOf(res)).code).toBe("missing_token");
  });

  it("a bad token: 401 invalid_token, with error=invalid_token in the challenge", async () => {
    verified = { ok: false, error: "invalid_token", detail: "expired" };
    const res = await api.bookings(get("/bookings"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("an app the host disconnected: 401, even with a token still in date", async () => {
    consent = false;
    const res = await api.me(get("/me"));
    expect(res.status).toBe(401);
    expect((await problemOf(res)).detail).toMatch(/disconnected/);
  });

  it("a read-only token can read but not cancel: 403 insufficient_scope naming the scope", async () => {
    verified = as("host", new Set(["bookings:read"]));
    const { booking } = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    expect((await api.booking(get(`/bookings/${booking.id}`), params(booking.id))).status).toBe(200);
    const res = await api.cancel(post(`/bookings/${booking.id}/cancel`), params(booking.id));
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain('scope="bookings:write"');
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]!.status).toBe(
      "confirmed",
    );
  });

  it("over the limit: 429 with Retry-After", async () => {
    deps.limit = async () => ({ ok: false, retryAfterSeconds: 42 });
    const res = await api.me(get("/me"));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
  });

  it("an unexpected error: 500 problem, reported, no details leaked", async () => {
    deps.hasConsent = async () => {
      throw new Error("db down: select … params: secret@example.com");
    };
    const res = await api.me(get("/me"));
    expect(res.status).toBe(500);
    const body = await problemOf(res);
    expect(body.detail).not.toMatch(/db down|secret/);
    expect(deps.report).toHaveBeenCalledOnce();
  });
});

describe("reading", () => {
  it("GET /me: the token's user, never anyone named in the request", async () => {
    const res = await api.me(get("/me?userId=other"));
    expect(meSchema.parse(await res.json())).toMatchObject({
      id: "host",
      username: "sakif",
      timeZone: "Asia/Dhaka",
    });
  });

  it("GET /event-types: the host's own, with their booking links", async () => {
    const body = eventTypeListSchema.parse(await (await api.eventTypes(get("/event-types"))).json());
    const bySlug = body.eventTypes.map((t) => [t.slug, t.durationMinutes, t.bookingUrl]).sort();
    expect(bySlug).toEqual([
      ["deep", 60, `${APP}/sakif/deep`],
      ["intro", 30, `${APP}/sakif/intro`],
    ]);
  });

  it("GET /bookings: overlapping the range, cancelled included, in order, UTC instants", async () => {
    const before = at("2026-11-30T00:00:00Z");
    const first = await book(db, at("2026-12-01T03:00:00Z"), before); // 09:00–09:30 Dhaka
    const gone = await book(db, at("2026-12-01T08:00:00Z"), before);
    await db
      .update(bookings)
      .set({ status: "cancelled", cancelledBy: "guest", cancelledAt: before })
      .where(eq(bookings.id, gone.booking.id));
    const late = await book(db, at("2026-12-01T17:00:00Z"), before); // 23:00 Dhaka
    await book(db, at("2026-12-02T03:00:00Z"), before); // the next day: outside
    // From 09:15 Dhaka (the first meeting is under way: overlap counts, not "starts inside") to midnight.
    const res = await api.bookings(
      get("/bookings?from=2026-12-01T09:15:00%2B06:00&to=2026-12-02T00:00:00%2B06:00"),
    );
    const body = bookingListSchema.parse(await res.json());
    expect(body.bookings.map((b) => b.id)).toEqual([first.booking.id, gone.booking.id, late.booking.id]);
    expect(body.bookings[0]).toMatchObject({
      start: "2026-12-01T03:00:00.000Z",
      status: "confirmed",
      hasNotes: true,
    });
    expect(body.bookings[1]!.status).toBe("cancelled");
    expect(body.truncated).toBe(false);
  });

  it("GET /bookings: never another host's", async () => {
    await book(db, at("2026-12-01T03:00:00Z"), at("2026-11-30T00:00:00Z"));
    verified = as("host");
    const mine = await api.bookings(get("/bookings?from=2026-11-30T00:00:00Z&to=2026-12-03T00:00:00Z"));
    expect(bookingListSchema.parse(await mine.json()).bookings).toHaveLength(1);
    verified = as("other");
    const res = await api.bookings(get("/bookings?from=2026-11-30T00:00:00Z&to=2026-12-03T00:00:00Z"));
    expect(bookingListSchema.parse(await res.json()).bookings).toEqual([]);
  });

  it("GET /bookings: a missing, backwards or too-long range is a 400 naming the field", async () => {
    for (const query of [
      "",
      "?from=yesterday&to=2026-12-02T00:00:00Z",
      "?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z",
      "?from=2026-12-01T00:00:00Z&to=2027-01-13T00:00:01Z", // 42 days and a second
    ]) {
      const res = await api.bookings(get(`/bookings${query}`));
      expect(res.status, query).toBe(400);
      const body = await problemOf(res);
      expect(body.code).toBe("invalid_request");
      expect(body.errors!.length).toBeGreaterThan(0);
    }
    const ok = await api.bookings(get("/bookings?from=2026-12-01T00:00:00Z&to=2027-01-12T00:00:00Z"));
    expect(ok.status).toBe(200);
  });

  it("GET /bookings/{id}: notes, answers and the AI brief; another host's or a made-up id is 404 (IDOR)", async () => {
    const { booking } = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    await db.insert(bookingBriefs).values({
      bookingId: booking.id,
      summary: "Ada wants to talk about the Q1 plan.",
      agenda: ["Q1 plan"],
      prepare: ["Last quarter's numbers"],
      model: "test-model",
    });
    const body = bookingSchema.parse(
      await (await api.booking(get(`/bookings/${booking.id}`), params(booking.id))).json(),
    );
    expect(body).toMatchObject({
      notes: "Private notes for the host",
      brief: { summary: "Ada wants to talk about the Q1 plan." },
      bookedThrough: null,
      actions: { cancel: true, markNoShow: false },
    });

    verified = as("other");
    const res = await api.booking(get(`/bookings/${booking.id}`), params(booking.id));
    expect(res.status).toBe(404);
    const madeUp = await api.booking(get("/bookings/nope"), params("nope"));
    expect(await problemOf(madeUp)).toMatchObject({ code: "not_found" });
    expect(await problemOf(res)).toEqual(await problemOf(await api.booking(get("/bookings/x"), params("x"))));
  });
});

describe("changing", () => {
  it("POST /cancel: cancels with the reason, starts the job once; a repeat answers 200 and starts nothing", async () => {
    const { booking } = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    const first = await api.cancel(
      post(`/bookings/${booking.id}/cancel`, '{"reason":"  Ill today  "}'),
      params(booking.id),
    );
    expect(first.status).toBe(200);
    expect(bookingSchema.parse(await first.json())).toMatchObject({
      status: "cancelled",
      cancelledBy: "host",
      cancellationReason: "Ill today",
      actions: { cancel: false },
    });
    expect(deps.onChanged).toHaveBeenCalledExactlyOnceWith({
      bookingId: booking.id,
      change: "cancelled",
      sequence: 1,
    });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(row).toMatchObject({ changedByClient: null, changedByHostId: "host" }); // by hand, not "through an assistant"

    const again = await api.cancel(post(`/bookings/${booking.id}/cancel`), params(booking.id));
    expect(again.status).toBe(200);
    expect(deps.onChanged).toHaveBeenCalledOnce();
  });

  it("POST /cancel: no body is fine; a started meeting is 409; another host's is 404 and untouched", async () => {
    const started = await book(db, at("2026-12-01T05:30:00Z"), at("2026-11-30T00:00:00Z"));
    const res = await api.cancel(post(`/bookings/${started.booking.id}/cancel`), params(started.booking.id));
    expect(res.status).toBe(409);
    expect((await problemOf(res)).code).toBe("not_changeable");

    const { booking } = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    verified = as("other");
    expect((await api.cancel(post(`/bookings/${booking.id}/cancel`), params(booking.id))).status).toBe(404);
    expect((await db.select().from(bookings).where(eq(bookings.id, booking.id)))[0]!.status).toBe(
      "confirmed",
    );
    expect(deps.onChanged).not.toHaveBeenCalled();
  });

  it("POST /cancel: a body that isn't JSON, or a reason too long, is a 400", async () => {
    const { booking } = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    const notJson = await api.cancel(
      post(`/bookings/${booking.id}/cancel`, "reason=ill"),
      params(booking.id),
    );
    expect(notJson.status).toBe(400);
    const long = JSON.stringify({ reason: "x".repeat(501) });
    const tooLong = await api.cancel(post(`/bookings/${booking.id}/cancel`, long), params(booking.id));
    expect((await problemOf(tooLong)).errors?.[0]?.path).toBe("reason");
  });

  it("PUT and DELETE /no-show: only once the meeting is over, and both are idempotent", async () => {
    const upcoming = await book(db, at("2026-12-02T04:00:00Z"), NOW);
    const early = new Request(`${BASE}/bookings/${upcoming.booking.id}/no-show`, { method: "PUT" });
    expect((await api.markNoShow(early, params(upcoming.booking.id))).status).toBe(409);

    const { booking } = await book(db, at("2026-12-01T04:00:00Z"), at("2026-11-30T00:00:00Z")); // over at 04:30
    const put = () => new Request(`${BASE}/bookings/${booking.id}/no-show`, { method: "PUT" });
    const marked = bookingSchema.parse(await (await api.markNoShow(put(), params(booking.id))).json());
    expect(marked).toMatchObject({ noShow: true, actions: { markNoShow: true } });
    expect((await api.markNoShow(put(), params(booking.id))).status).toBe(200);

    const del = () => new Request(`${BASE}/bookings/${booking.id}/no-show`, { method: "DELETE" });
    expect(bookingSchema.parse(await (await api.clearNoShow(del(), params(booking.id))).json()).noShow).toBe(
      false,
    );
    expect((await api.clearNoShow(del(), params(booking.id))).status).toBe(200);

    verified = as("other");
    expect((await api.markNoShow(put(), params(booking.id))).status).toBe(404);
  });
});

describe("push devices (Day 36)", () => {
  const PHONE = "6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f";
  const device = (method: "PUT" | "DELETE", installId: string, body?: string) =>
    new Request(`${BASE}/devices/${installId}`, { method, body });
  const installParams = (installId: string) => ({ params: Promise.resolve({ installId }) });
  const rows = () => db.select().from(pushDevices);

  it("PUT registers the token for the TOKEN's user and app, whatever the body says; repeating is harmless", async () => {
    const body = JSON.stringify({ fid: "  fcm-1  ", userId: "other" });
    const res = await api.putDevice(device("PUT", PHONE, body), installParams(PHONE));
    expect(res.status).toBe(200);
    expect(deviceSchema.parse(await res.json())).toEqual({ installId: PHONE, updatedAt: NOW.toISOString() });
    await api.putDevice(device("PUT", PHONE, body), installParams(PHONE));

    expect(await rows()).toMatchObject([
      { installId: PHONE, userId: "host", clientId: MOBILE_CLIENT.id, fid: "fcm-1" },
    ]);
  });

  it("a read-only token is enough: being told about bookings is reading them", async () => {
    verified = as("host", new Set(["bookings:read"]));
    const res = await api.putDevice(device("PUT", PHONE, '{"fid":"t"}'), installParams(PHONE));
    expect(res.status).toBe(200);
  });

  it("a made-up install id or a missing token is a 400 naming the field", async () => {
    const bad = await api.putDevice(device("PUT", "phone-1", '{"fid":"t"}'), installParams("phone-1"));
    expect(bad.status).toBe(400);
    expect((await problemOf(bad)).errors).toEqual([{ path: "installId", message: "Must be a UUID." }]);
    const empty = await api.putDevice(device("PUT", PHONE), installParams(PHONE));
    expect((await problemOf(empty)).errors?.[0]?.path).toBe("fid");
    expect(await rows()).toEqual([]);
  });

  it("DELETE: 204 with no body, idempotent, and another host's phone is untouched (IDOR)", async () => {
    await api.putDevice(device("PUT", PHONE, '{"fid":"t"}'), installParams(PHONE));
    verified = as("other");
    const theirs = await api.deleteDevice(device("DELETE", PHONE), installParams(PHONE));
    expect(theirs.status).toBe(204);
    expect(await rows()).toHaveLength(1);

    verified = as("host");
    for (let i = 0; i < 2; i++) {
      const res = await api.deleteDevice(device("DELETE", PHONE), installParams(PHONE));
      expect(res.status).toBe(204);
      expect(await res.text()).toBe("");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(await rows()).toEqual([]);
  });
});
