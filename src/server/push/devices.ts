import { and, eq, inArray, ne } from "drizzle-orm";
import { pushDevices } from "@/db/schema";
import type { Database } from "@/db/types";

/*
 * The phones that get push notifications (Day 36). The user always comes from
 * the caller's token, never from the request; every write is scoped to it.
 */

export type DeviceInput = {
  userId: string;
  /** The app the phone signed in with (the token's `azp`): Disconnect removes its devices. */
  clientId: string;
  installId: string;
  fid: string;
};

/**
 * Registers a phone, or updates it after its FID changed. Idempotent: the
 * same PUT twice leaves one row.
 *
 * A FID already registered under another install or account moves here (the
 * other row is deleted): a phone belongs to whoever signed in on it last, so
 * the previous account's bookings can't show up on it.
 */
export async function registerDevice(
  db: Database,
  input: DeviceInput,
  now: Date,
): Promise<{ installId: string; updatedAt: Date }> {
  return db.transaction(async (tx) => {
    await tx
      .delete(pushDevices)
      .where(and(eq(pushDevices.fid, input.fid), ne(pushDevices.installId, input.installId)));
    const [row] = await tx
      .insert(pushDevices)
      .values({ ...input, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: pushDevices.installId,
        // A reinstall keeps no install id, so a conflict is this phone: whoever signs in on it now owns it.
        set: { userId: input.userId, clientId: input.clientId, fid: input.fid, updatedAt: now },
      })
      .returning({ installId: pushDevices.installId, updatedAt: pushDevices.updatedAt });
    return row!;
  });
}

/**
 * Sign-out on the phone. Only the caller's own row: another account's install
 * id does nothing (and still answers 204, so it reveals nothing either).
 */
export async function removeDevice(db: Database, userId: string, installId: string): Promise<boolean> {
  const removed = await db
    .delete(pushDevices)
    .where(and(eq(pushDevices.installId, installId), eq(pushDevices.userId, userId)))
    .returning({ installId: pushDevices.installId });
  return removed.length > 0;
}

export type DeviceTarget = { userId: string; fid: string };

/** Every registered phone of these hosts. */
export async function devicesOf(db: Database, userIds: string[]): Promise<DeviceTarget[]> {
  if (userIds.length === 0) return [];
  return db
    .select({ userId: pushDevices.userId, fid: pushDevices.fid })
    .from(pushDevices)
    .where(inArray(pushDevices.userId, userIds));
}

/** FCM said this FID reaches no app any more (uninstalled, data cleared). */
export async function removeDeviceByFid(db: Database, fid: string): Promise<void> {
  await db.delete(pushDevices).where(eq(pushDevices.fid, fid));
}
