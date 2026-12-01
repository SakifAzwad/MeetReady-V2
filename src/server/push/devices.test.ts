import { beforeEach, describe, expect, it } from "vitest";
import { oauthConsent, pushDevices, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { MOBILE_CLIENT } from "@/lib/api";
import { disconnectAssistant } from "@/server/mcp/clients";
import { createTestDb } from "@/test/db";
import { devicesOf, registerDevice, removeDevice, removeDeviceByFid } from "./devices";

/*
 * Day 36: the phones that get push notifications, on a real (in-memory)
 * Postgres. The app's client (`meetready-mobile`) comes from migration 0017.
 */

const NOW = new Date("2026-12-01T09:00:00Z");
const PHONE = "6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f";
const OTHER_PHONE = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

let db: Database;

beforeEach(async () => {
  db = await createTestDb();
  for (const id of ["ada", "grace"]) {
    await db.insert(user).values({ id, name: id, email: `${id}@example.com`, timeZone: "UTC" });
  }
}, 30_000);

const register = (userId: string, installId: string, fid: string, at = NOW) =>
  registerDevice(db, { userId, clientId: MOBILE_CLIENT.id, installId, fid }, at);

const rows = () =>
  db
    .select({ installId: pushDevices.installId, userId: pushDevices.userId, fid: pushDevices.fid })
    .from(pushDevices)
    .orderBy(pushDevices.installId);

describe("push devices (Day 36)", () => {
  it("registering twice is one row; a changed FID updates it", async () => {
    await register("ada", PHONE, "t1");
    await register("ada", PHONE, "t1");
    const later = new Date(NOW.getTime() + 60_000);
    const row = await register("ada", PHONE, "t2", later);

    expect(row).toEqual({ installId: PHONE, updatedAt: later });
    expect(await rows()).toEqual([{ installId: PHONE, userId: "ada", fid: "t2" }]);
  });

  it("a phone notifies whoever signed in on it last: the FID leaves the previous account", async () => {
    // Ada signed out while offline: her row stayed. Grace signs in on the same phone (same FID,
    // and a fresh install id if the app was reinstalled).
    await register("ada", PHONE, "shared-fid");
    await register("grace", OTHER_PHONE, "shared-fid");

    expect(await rows()).toEqual([{ installId: OTHER_PHONE, userId: "grace", fid: "shared-fid" }]);
    expect(await devicesOf(db, ["ada"])).toEqual([]);
  });

  it("the same install signing in as someone else changes hands", async () => {
    await register("ada", PHONE, "t1");
    await register("grace", PHONE, "t1");
    expect(await rows()).toEqual([{ installId: PHONE, userId: "grace", fid: "t1" }]);
  });

  it("sign-out removes only the caller's own device (IDOR)", async () => {
    await register("ada", PHONE, "t1");
    expect(await removeDevice(db, "grace", PHONE)).toBe(false);
    expect(await rows()).toHaveLength(1);
    expect(await removeDevice(db, "ada", PHONE)).toBe(true);
    expect(await rows()).toEqual([]);
  });

  it("finds every phone of the given hosts, and forgets a FID FCM no longer knows", async () => {
    await register("ada", PHONE, "t1");
    await register("grace", OTHER_PHONE, "t2");

    expect(await devicesOf(db, ["ada"])).toEqual([{ userId: "ada", fid: "t1" }]);
    expect(await devicesOf(db, [])).toEqual([]);
    await removeDeviceByFid(db, "t2");
    expect(await devicesOf(db, ["ada", "grace"])).toEqual([{ userId: "ada", fid: "t1" }]);
  });

  it("Disconnect on the dashboard deletes the app's phones in the same transaction", async () => {
    const consent = (id: string, userId: string) => ({
      id,
      clientId: MOBILE_CLIENT.id,
      userId,
      scopes: ["bookings:read", "offline_access"],
      createdAt: NOW,
      updatedAt: NOW,
    });
    await db.insert(oauthConsent).values([consent("k1", "ada"), consent("k2", "grace")]);
    await register("ada", PHONE, "t1");
    await register("grace", OTHER_PHONE, "t2");

    expect(await disconnectAssistant(db, "ada", MOBILE_CLIENT.id, NOW)).toEqual({ ok: true });

    expect(await rows()).toEqual([{ installId: OTHER_PHONE, userId: "grace", fid: "t2" }]);
  });
});
