import { eq } from "drizzle-orm";
import { user } from "@/db/schema";
import type { Database } from "@/db/types";
import { formatAnswer } from "@/lib/validation/questions";
import { listEventTypes } from "@/server/event-types";
import {
  cancelBookingAsHost,
  getHostBooking,
  listHostBookingsInRange,
  setNoShow,
  type HostBookingRow,
} from "@/server/manage-booking";
import type { BookingChangeNotice } from "@/server/mcp/tools";
import { registerDevice, removeDevice } from "@/server/push/devices";
import type { ApiBooking, ApiDevice, ApiEventType, BookingSummary, Me, ProblemCode } from "./schemas";
import type { ApiCaller } from "./types";

/*
 * What each endpoint does (Day 33), as plain functions over their dependencies,
 * like the MCP tools: no HTTP here, so tests call them directly. The user is
 * ALWAYS the token's (`caller.userId`), never anything in the request, and every
 * query below is scoped to them (another host's booking looks exactly like a
 * missing one: 404, never 403).
 *
 * The data functions are the dashboard's and MCP's own (manage-booking.ts):
 * the app is a third screen on the same rules, not a third copy of them.
 */

export type ApiDeps = {
  db: Database;
  /** The public origin, for booking links. */
  appUrl: string;
  now: () => Date;
  /** After a cancel: the background job (Google Calendar, then the guest's email). */
  onChanged?: (change: BookingChangeNotice) => void;
};

export type Outcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ProblemCode; detail: string; errors?: { path: string; message: string }[] };

const notFound = { ok: false, code: "not_found", detail: "No booking with that id." } as const;

/** The most bookings one list returns (42 days of a busy calendar fits easily). */
export const MAX_LISTED = 500;

export async function getMe(deps: ApiDeps, caller: ApiCaller): Promise<Outcome<Me>> {
  const [row] = await deps.db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      username: user.username,
      timeZone: user.timeZone,
      image: user.image,
    })
    .from(user)
    .where(eq(user.id, caller.userId));
  // A deleted account with a token still in date (tokens live an hour): the token no longer names anyone.
  if (!row) return { ok: false, code: "invalid_token", detail: "This account no longer exists." };
  return { ok: true, data: row };
}

export async function listMyEventTypes(
  deps: ApiDeps,
  caller: ApiCaller,
): Promise<Outcome<{ eventTypes: ApiEventType[] }>> {
  const me = await getMe(deps, caller);
  if (!me.ok) return me;
  const types = await listEventTypes(deps.db, caller.userId);
  const username = me.data.username;
  return {
    ok: true,
    data: {
      eventTypes: types.map((t) => ({
        id: t.id,
        slug: t.slug,
        title: t.title,
        durationMinutes: t.durationMinutes,
        location: t.locationType,
        color: t.color,
        active: t.isActive,
        bookingUrl: username ? `${deps.appUrl}/${username}/${t.slug}` : null,
      })),
    },
  };
}

export async function listBookings(
  deps: ApiDeps,
  caller: ApiCaller,
  range: { from: Date; to: Date },
): Promise<Outcome<{ bookings: BookingSummary[]; truncated: boolean }>> {
  const { rows, truncated } = await listHostBookingsInRange(deps.db, caller.userId, range, MAX_LISTED);
  return { ok: true, data: { bookings: rows.map(summary), truncated } };
}

export async function getBooking(
  deps: ApiDeps,
  caller: ApiCaller,
  bookingId: string,
): Promise<Outcome<ApiBooking>> {
  const row = await getHostBooking(deps.db, caller.userId, bookingId);
  if (!row) return notFound;
  return { ok: true, data: details(row, deps.now()) };
}

/**
 * Cancelled by the host BY HAND: the app is the host's own screen, like the
 * dashboard, not an assistant acting for them (no `byAssistant`, so no "through
 * Claude" receipt). Safe to repeat: cancelling a cancelled booking answers with
 * the booking as it is (a retry after a lost response must not look like a
 * failure), and only a real change starts the job.
 */
export async function cancelBooking(
  deps: ApiDeps,
  caller: ApiCaller,
  bookingId: string,
  reason: string | null,
): Promise<Outcome<ApiBooking>> {
  const now = deps.now();
  const result = await cancelBookingAsHost(deps.db, caller.userId, bookingId, reason, now);
  if (!result.ok && result.error === "not_found") return notFound;
  const row = await getHostBooking(deps.db, caller.userId, bookingId);
  if (!row) return notFound;
  if (!result.ok && row.status !== "cancelled") {
    return { ok: false, code: "not_changeable", detail: "The meeting has started or is over." };
  }
  if (result.ok) deps.onChanged?.({ bookingId, change: "cancelled", sequence: result.sequence });
  return { ok: true, data: details(row, now) };
}

/** Mark (true) or clear (false) a no-show. Both are idempotent: the end state is what was asked. */
export async function setBookingNoShow(
  deps: ApiDeps,
  caller: ApiCaller,
  bookingId: string,
  noShow: boolean,
): Promise<Outcome<ApiBooking>> {
  const now = deps.now();
  const result = await setNoShow(deps.db, caller.userId, bookingId, noShow, now);
  if (!result.ok) {
    return result.error === "not_found"
      ? notFound
      : {
          ok: false,
          code: "not_changeable",
          detail: "Only a confirmed meeting that has ended can be marked.",
        };
  }
  const row = await getHostBooking(deps.db, caller.userId, bookingId);
  return row ? { ok: true, data: details(row, now) } : notFound;
}

/**
 * Day 36: this phone gets the host's push notifications from now on. The
 * device is the token's user's and app's (`caller`), whatever the body says.
 */
export async function putDevice(
  deps: ApiDeps,
  caller: ApiCaller,
  installId: string,
  fid: string,
): Promise<Outcome<ApiDevice>> {
  const row = await registerDevice(
    deps.db,
    { userId: caller.userId, clientId: caller.clientId, installId, fid },
    deps.now(),
  );
  return { ok: true, data: { installId: row.installId, updatedAt: row.updatedAt.toISOString() } };
}

/** Day 36: sign-out on the phone. 204 whether or not it was there (idempotent; reveals nothing). */
export async function deleteDevice(
  deps: ApiDeps,
  caller: ApiCaller,
  installId: string,
): Promise<Outcome<null>> {
  await removeDevice(deps.db, caller.userId, installId);
  return { ok: true, data: null };
}

function summary(b: HostBookingRow): BookingSummary {
  return {
    id: b.id,
    start: b.startsAt.toISOString(),
    end: b.endsAt.toISOString(),
    status: b.status,
    title: b.eventTitle,
    color: b.eventColor,
    guest: { name: b.guestName, email: b.guestEmail, timeZone: b.guestTimeZone },
    team: b.team,
    hosts: b.hosts,
    organizerId: b.hostId,
    meetUrl: b.meetUrl,
    rescheduled: b.rescheduledAt !== null,
    noShow: b.noShowAt !== null,
    hasNotes: !!b.guestNotes || b.answers.length > 0,
    hasBrief: b.brief !== null,
  };
}

function details(b: HostBookingRow, now: Date): ApiBooking {
  const confirmed = b.status === "confirmed";
  return {
    ...summary(b),
    notes: b.guestNotes,
    answers: b.answers.map((a) => ({ question: a.label, answer: formatAnswer(a) })),
    brief: b.brief,
    cancelledBy: b.cancelledBy,
    cancellationReason: b.cancellationReason,
    bookedThrough: b.source === "assistant" ? (b.assistantName ?? "an AI assistant") : null,
    // The same rules as cancelBookingAsHost's and setNoShow's WHERE clauses.
    actions: { cancel: confirmed && b.startsAt > now, markNoShow: confirmed && b.endsAt <= now },
  };
}
