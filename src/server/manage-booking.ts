import { and, asc, desc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { alias, type PgUpdateSetSource } from "drizzle-orm/pg-core";
import { z } from "zod";
import { pgErrorCode, PG_EXCLUSION_VIOLATION } from "@/db/errors";
import { bookingBriefs, bookingHosts, bookings, eventTypes, oauthClient, teams, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { addMinutes, subtractInterval } from "@/lib/scheduling/intervals";
import type { BookingAnswer } from "@/lib/validation/questions";
import type { MeetingBrief } from "./ai/brief";
import { busyLoadRange, eventTypeForBooking, getBookableSlots, hostsBusyTimes, lockHosts } from "./booking";
import { CalendarUnavailableError, type ExternalBusy } from "./calendar/busy";
import { hostedBy } from "./hosted-by";
import { hashManageToken, manageTokenSchema, openManageToken } from "./manage-token";

/*
 * After a booking exists: the guest manages it with their token, the host
 * manages it from the dashboard. Two kinds of authorisation, same habit as
 * everywhere: who you are decides the WHERE clause.
 *   guest -> WHERE manage_token_hash = sha256(token)
 *   host  -> WHERE the session user is one of the booking's hosts (hostedBy)
 */

/** Everything the manage page and the emails need about one booking. */
export type BookingDetails = {
  id: string;
  status: "confirmed" | "cancelled";
  startsAt: Date;
  endsAt: Date;
  sequence: number;
  guestName: string;
  guestEmail: string;
  guestTimeZone: string;
  guestNotes: string | null;
  answers: BookingAnswer[];
  cancelledBy: "host" | "guest" | null;
  cancellationReason: string | null;
  eventTypeId: string;
  eventTitle: string;
  eventSlug: string;
  eventActive: boolean;
  /** Day 29: set for a team's event type (a collective meeting). */
  eventTeamId: string | null;
  /** Day 30: that team's address and name (null for a personal booking), for moving it on the team's page. */
  team: { slug: string; name: string } | null;
  durationMinutes: number;
  locationType: (typeof eventTypes.$inferSelect)["locationType"];
  locationValue: string | null;
  hostId: string;
  hostName: string;
  /** Day 30: the organizer's own name. hostName names every host of a team meeting ("Ada and Grace"). */
  organizerName: string;
  hostEmail: string;
  hostTimeZone: string;
  hostUsername: string | null;
  /** Day 16: the host's Google Calendar event, its Meet link, and whether Google matches. */
  calendarEventId: string | null;
  meetUrl: string | null;
  calendarSync: "synced" | "failed" | null;
  /** Day 22: who made it, and which assistant (its registered name) when the host used one. */
  source: "booking_page" | "assistant";
  assistantName: string | null;
  /** Day 24: who moved it last (null: never, or a guest before Day 24). */
  rescheduledBy: "host" | "guest" | null;
  /** Day 24: the latest cancel or move was made through an assistant: its id, and its name if it still exists. */
  changedByClient: string | null;
  changeAssistantName: string | null;
  /** Day 30: which host made the latest cancel or move (null: the guest, or the organizer before Day 30). */
  changedByHostId: string | null;
  changedByHostName: string | null;
  /**
   * Day 29: the other hosts of a team meeting (organizer excluded), for their
   * own emails. Loaded where emails and the guest's page need it; elsewhere
   * left out. For a team meeting, hostName then names everyone ("Ada and Grace").
   */
  coHosts?: { id: string; name: string; email: string; timeZone: string }[];
};

/** The assistant behind the latest change (Day 24): the same table, joined a second time. */
const changeClient = alias(oauthClient, "change_client");
/** Day 30: the host behind the latest change, the user table joined a second time. */
const changer = alias(user, "changer");

const detailsColumns = {
  id: bookings.id,
  status: bookings.status,
  startsAt: bookings.startsAt,
  endsAt: bookings.endsAt,
  sequence: bookings.sequence,
  guestName: bookings.guestName,
  guestEmail: bookings.guestEmail,
  guestTimeZone: bookings.guestTimeZone,
  guestNotes: bookings.guestNotes,
  answers: bookings.answers,
  cancelledBy: bookings.cancelledBy,
  cancellationReason: bookings.cancellationReason,
  eventTypeId: eventTypes.id,
  eventTitle: eventTypes.title,
  eventSlug: eventTypes.slug,
  eventActive: eventTypes.isActive,
  eventTeamId: eventTypes.teamId,
  team: { slug: teams.slug, name: teams.name },
  durationMinutes: eventTypes.durationMinutes,
  locationType: eventTypes.locationType,
  locationValue: eventTypes.locationValue,
  hostId: user.id,
  hostName: user.name,
  organizerName: user.name,
  hostEmail: user.email,
  hostTimeZone: user.timeZone,
  hostUsername: user.username,
  calendarEventId: bookings.calendarEventId,
  meetUrl: bookings.meetUrl,
  calendarSync: bookings.calendarSync,
  source: bookings.source,
  assistantName: oauthClient.name,
  rescheduledBy: bookings.rescheduledBy,
  changedByClient: bookings.changedByClient,
  changeAssistantName: changeClient.name,
  changedByHostId: bookings.changedByHostId,
  changedByHostName: changer.name,
};

function selectDetails(db: Database) {
  return (
    db
      .select(detailsColumns)
      .from(bookings)
      .innerJoin(eventTypes, eq(eventTypes.id, bookings.eventTypeId))
      .leftJoin(teams, eq(teams.id, eventTypes.teamId))
      .innerJoin(user, eq(user.id, bookings.hostId))
      // Only for bookings an assistant made; null (and harmless) for the rest, or once the client is gone.
      .leftJoin(oauthClient, eq(oauthClient.clientId, bookings.createdByClient))
      .leftJoin(changeClient, eq(changeClient.clientId, bookings.changedByClient))
      .leftJoin(changer, eq(changer.id, bookings.changedByHostId))
  );
}

export async function getBookingDetails(db: Database, bookingId: string): Promise<BookingDetails | null> {
  if (!z.uuid().safeParse(bookingId).success) return null;
  const [row] = await selectDetails(db).where(eq(bookings.id, bookingId));
  return row ? withTeamHosts(db, row) : null;
}

const names = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/**
 * Day 29: a team meeting is "with" all of its hosts. The guest's emails and
 * page name every one ("Ada Lovelace and Grace Hopper"), organizer first, and
 * each co-host gets their own copy of the host's email.
 */
async function withTeamHosts(db: Database, row: BookingDetails): Promise<BookingDetails> {
  if (!row.eventTeamId) return row;
  const hosts = await db
    .select({ id: user.id, name: user.name, email: user.email, timeZone: user.timeZone })
    .from(bookingHosts)
    .innerJoin(user, eq(user.id, bookingHosts.hostId))
    .where(eq(bookingHosts.bookingId, row.id))
    .orderBy(asc(user.name));
  const coHosts = hosts.filter((h) => h.id !== row.hostId);
  return { ...row, hostName: names.format([row.hostName, ...coHosts.map((h) => h.name)]), coHosts };
}

/**
 * The guest's manage token for a booking, for an email sent by a background
 * job (Day 17). Null when there's no encrypted copy (made before Day 17) or it
 * can't be opened (e.g. the secret was rotated): the email then goes without
 * the link. Kept out of BookingDetails on purpose: the secret only leaves the
 * database where an email is being written.
 */
export async function readManageToken(
  db: Database,
  bookingId: string,
  secret: string,
): Promise<string | null> {
  const [row] = await db
    .select({ sealed: bookings.manageTokenEncrypted })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return row?.sealed ? openManageToken(row.sealed, bookingId, secret) : null;
}

// ─── Guest: by manage token ─────────────────────────────────────────────────────

export async function getBookingByToken(db: Database, token: string): Promise<BookingDetails | null> {
  // Malformed tokens never reach the database.
  if (!manageTokenSchema.safeParse(token).success) return null;
  const [row] = await selectDetails(db).where(eq(bookings.manageTokenHash, hashManageToken(token)));
  return row ? withTeamHosts(db, row) : null;
}

export type ManageError = "not_found" | "not_changeable";

/** Only confirmed meetings that haven't started can be cancelled or moved. */
const changeable = (now: Date) => and(eq(bookings.status, "confirmed"), gt(bookings.startsAt, now));

export async function cancelBookingByToken(
  db: Database,
  token: string,
  reason: string | null,
  now: Date,
): Promise<{ ok: true; bookingId: string; sequence: number } | { ok: false; error: ManageError }> {
  if (!manageTokenSchema.safeParse(token).success) return { ok: false, error: "not_found" };
  const hash = hashManageToken(token);
  // One UPDATE with the conditions in the WHERE: no "read, check, then write"
  // gap in which another request could change the row.
  const [row] = await db
    .update(bookings)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelledBy: "guest",
      cancellationReason: reason,
      changedByClient: null,
      changedByHostId: null,
      sequence: sql`${bookings.sequence} + 1`,
    })
    .where(and(eq(bookings.manageTokenHash, hash), changeable(now)))
    .returning({ id: bookings.id, sequence: bookings.sequence });
  if (row) return { ok: true, bookingId: row.id, sequence: row.sequence };
  // Nothing updated: tell "no such booking" apart from "too late / already cancelled".
  const exists = await getBookingByToken(db, token);
  return { ok: false, error: exists ? "not_changeable" : "not_found" };
}

export type RescheduleResult =
  | { ok: true; bookingId: string; previousStartsAt: Date; sequence: number }
  | { ok: false; error: ManageError | "slot_unavailable" | "slot_taken" | "calendar_unavailable" };

/** Shared by the guest's and the host's reschedule (and the race-test seam). */
type MoveOptions = {
  /** The hosts' calendars: checked live, fail closed (same as createBooking). */
  calendar?: ExternalBusy;
  afterCheck?: () => Promise<void>;
};

/**
 * Moves a booking to a new start. Same three layers as createBooking:
 * the hosts' locks, re-check with generateSlots (ignoring this booking, so a
 * meeting can move by 15 minutes even though its old time overlaps the new),
 * and the exclusion constraint as the last guard.
 *
 * The booking keeps its id and manage link; `sequence` goes up so calendar
 * apps treat the new invite as an update of the old one.
 *
 * Day 24: one core for both people who can move a meeting. Only two things
 * differ: how the booking is found (the guest's token hash, or the host in the
 * WHERE clause) and what's recorded about who moved it.
 *
 * Day 30: team meetings too. The event type comes from eventTypeForBooking
 * (by id, with the MEETING's hosts), so every host's hours, bookings and Google
 * calendar decide, every host's lock is taken (sorted, Day 29 story 1), and
 * the triggers move every host's booking_hosts row in the same UPDATE.
 */
async function moveBooking(
  db: Database,
  find: (db: Database) => Promise<BookingDetails | null>,
  newStart: Date,
  now: Date,
  options: MoveOptions,
  /** Columns written with the move: who moved it, and anything else the caller needs saved. */
  recordWho: (bookingId: string) => PgUpdateSetSource<typeof bookings>,
): Promise<RescheduleResult> {
  const window = { start: newStart, end: addMinutes(newStart, 1) };
  let externalBusy: { start: Date; end: Date }[] = [];
  if (options.calendar) {
    const current = await find(db);
    if (!current) return { ok: false, error: "not_found" };
    const eventType = await eventTypeForBooking(db, current);
    if (!eventType) return { ok: false, error: "not_changeable" };
    try {
      // The booking's own event is in the organizer's calendar (Day 16), and since Day 30 in each
      // invited co-host's too: it mustn't block its own move.
      externalBusy = subtractInterval(
        await hostsBusyTimes(options.calendar, eventType.hosts, busyLoadRange(window), "live"),
        { start: current.startsAt, end: current.endsAt },
      );
    } catch (error) {
      if (error instanceof CalendarUnavailableError) return { ok: false, error: "calendar_unavailable" };
      throw error;
    }
  }
  try {
    return await db.transaction(async (tx) => {
      const current = await find(tx);
      if (!current) return { ok: false, error: "not_found" } as const;

      // The event type must still be bookable (active, organizer onboarded). Found by id, with the
      // meeting's own hosts: never by username + slug, which a team's event type can share (Day 29).
      const eventType = await eventTypeForBooking(tx, current);
      if (!eventType) return { ok: false, error: "not_changeable" } as const;

      // Every host's lock, in sorted order, before reading anyone's bookings.
      await lockHosts(
        tx,
        eventType.hosts.map((h) => h.id),
      );

      // Re-read under the locks: the booking may have been cancelled or moved meanwhile.
      const [fresh] = await tx
        .select({ status: bookings.status, startsAt: bookings.startsAt })
        .from(bookings)
        .where(eq(bookings.id, current.id));
      if (!fresh || fresh.status !== "confirmed" || fresh.startsAt <= now) {
        return { ok: false, error: "not_changeable" } as const;
      }

      const slots = await getBookableSlots(tx, eventType, window, now, {
        excludeBookingId: current.id,
        externalBusy,
      });
      if (!slots.some((s) => s.start.getTime() === newStart.getTime())) {
        return { ok: false, error: "slot_unavailable" } as const;
      }
      await options.afterCheck?.();

      // The triggers copy the new times to every host's booking_hosts row; if any host is in
      // another meeting then, this UPDATE fails (23P01) and nothing moves.
      const [moved] = await tx
        .update(bookings)
        .set({
          startsAt: newStart,
          endsAt: addMinutes(newStart, eventType.durationMinutes),
          rescheduledAt: now,
          sequence: sql`${bookings.sequence} + 1`,
          ...recordWho(current.id),
        })
        .where(eq(bookings.id, current.id))
        .returning({ sequence: bookings.sequence });
      return {
        ok: true,
        bookingId: current.id,
        previousStartsAt: fresh.startsAt,
        sequence: moved!.sequence,
      } as const;
    });
  } catch (error) {
    if (pgErrorCode(error) === PG_EXCLUSION_VIOLATION) return { ok: false, error: "slot_taken" };
    throw error;
  }
}

export async function rescheduleBookingByToken(
  db: Database,
  token: string,
  newStart: Date,
  now: Date,
  options: MoveOptions & {
    /**
     * Day 17: bookings made before Day 17 have no encrypted copy of the token.
     * The guest just proved they hold it, so it's saved now (only if missing),
     * and later emails about this booking can carry the link again.
     */
    sealToken?: (token: string, bookingId: string) => string;
  } = {},
): Promise<RescheduleResult> {
  if (!manageTokenSchema.safeParse(token).success) return { ok: false, error: "not_found" };
  return moveBooking(
    db,
    (d) => getBookingByToken(d, token),
    newStart,
    now,
    options,
    (bookingId) => {
      const sealed = options.sealToken?.(token, bookingId);
      return {
        rescheduledBy: "guest",
        changedByClient: null,
        changedByHostId: null,
        ...(sealed && { manageTokenEncrypted: sql`coalesce(${bookings.manageTokenEncrypted}, ${sealed})` }),
      };
    },
  );
}

// ─── Host: by session ───────────────────────────────────────────────────────────

export type BookingsView = "upcoming" | "past" | "cancelled";

export type HostBookingRow = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  guestName: string;
  guestEmail: string;
  guestTimeZone: string;
  guestNotes: string | null;
  answers: BookingAnswer[];
  status: "confirmed" | "cancelled";
  cancelledBy: "host" | "guest" | null;
  cancellationReason: string | null;
  rescheduledAt: Date | null;
  eventTitle: string;
  eventColor: string;
  meetUrl: string | null;
  calendarSync: "synced" | "failed" | null;
  /** Day 18: the AI meeting brief, when one was written. */
  brief: MeetingBrief | null;
  /** Day 22: made by the host through an assistant (its registered name), or by a guest on the page. */
  source: "booking_page" | "assistant";
  assistantName: string | null;
  /** Day 24: who moved it last, and whether the latest cancel or move went through an assistant (its name). */
  rescheduledBy: "host" | "guest" | null;
  changedByClient: string | null;
  changeAssistantName: string | null;
  /** Day 25: when the host marked that the guest didn't show up (null: attended, or not marked). */
  noShowAt: Date | null;
  /** Day 30: the organizer (whose Google Calendar holds the event); not the viewer, for a co-host. */
  hostId: string;
  /** Day 30: which host made the latest cancel or move (see BookingDetails). */
  changedByHostId: string | null;
  changedByHostName: string | null;
  /** Day 30: the team, for a team meeting. */
  team: { name: string; slug: string } | null;
  /** Day 30: everyone in a team meeting, organizer first ([] for a personal booking). */
  hosts: { id: string; name: string }[];
};

/** The Bookings page's columns, joined to the event type and the brief. Unscoped: callers add hostedBy. */
const hostBookingQuery = (db: Database) =>
  db
    .select({
      id: bookings.id,
      startsAt: bookings.startsAt,
      endsAt: bookings.endsAt,
      guestName: bookings.guestName,
      guestEmail: bookings.guestEmail,
      guestTimeZone: bookings.guestTimeZone,
      guestNotes: bookings.guestNotes,
      answers: bookings.answers,
      status: bookings.status,
      cancelledBy: bookings.cancelledBy,
      cancellationReason: bookings.cancellationReason,
      rescheduledAt: bookings.rescheduledAt,
      eventTitle: eventTypes.title,
      eventColor: eventTypes.color,
      meetUrl: bookings.meetUrl,
      calendarSync: bookings.calendarSync,
      // A left join: most bookings have no brief. Drizzle returns null for the whole object then.
      brief: { summary: bookingBriefs.summary, agenda: bookingBriefs.agenda, prepare: bookingBriefs.prepare },
      source: bookings.source,
      assistantName: oauthClient.name,
      rescheduledBy: bookings.rescheduledBy,
      changedByClient: bookings.changedByClient,
      changeAssistantName: changeClient.name,
      noShowAt: bookings.noShowAt,
      hostId: bookings.hostId,
      changedByHostId: bookings.changedByHostId,
      changedByHostName: changer.name,
      team: { name: teams.name, slug: teams.slug },
    })
    .from(bookings)
    .innerJoin(eventTypes, eq(eventTypes.id, bookings.eventTypeId))
    .leftJoin(teams, eq(teams.id, eventTypes.teamId))
    .leftJoin(bookingBriefs, eq(bookingBriefs.bookingId, bookings.id))
    .leftJoin(oauthClient, eq(oauthClient.clientId, bookings.createdByClient))
    .leftJoin(changeClient, eq(changeClient.clientId, bookings.changedByClient))
    .leftJoin(changer, eq(changer.id, bookings.changedByHostId));

export async function listHostBookings(
  db: Database,
  hostId: string,
  view: BookingsView,
  now: Date,
  limit = 100,
): Promise<HostBookingRow[]> {
  const base = hostBookingQuery(db);
  // Day 30: every meeting this user hosts, team meetings they don't organize included.
  const mine = hostedBy(hostId);
  switch (view) {
    case "upcoming": // still running counts as upcoming
      return withHosts(
        db,
        await base
          .where(and(mine, eq(bookings.status, "confirmed"), gt(bookings.endsAt, now)))
          .orderBy(asc(bookings.startsAt))
          .limit(limit),
      );
    case "past":
      return withHosts(
        db,
        await base
          .where(and(mine, eq(bookings.status, "confirmed"), lte(bookings.endsAt, now)))
          .orderBy(desc(bookings.startsAt))
          .limit(limit),
      );
    case "cancelled":
      return withHosts(
        db,
        await base
          .where(and(mine, eq(bookings.status, "cancelled")))
          .orderBy(desc(bookings.startsAt))
          .limit(limit),
      );
  }
}

/**
 * Day 33 (the REST API's agenda): every booking of this host that overlaps [from, to), cancelled ones
 * included (the app shows them struck through), in start order. Overlap, like the week view: a meeting
 * from 23:30 to 00:30 belongs to both days. One row more than `limit` is read to tell the caller the list
 * was cut.
 */
export async function listHostBookingsInRange(
  db: Database,
  hostId: string,
  range: { from: Date; to: Date },
  limit: number,
): Promise<{ rows: HostBookingRow[]; truncated: boolean }> {
  const rows = await hostBookingQuery(db)
    .where(and(hostedBy(hostId), lt(bookings.startsAt, range.to), gt(bookings.endsAt, range.from)))
    .orderBy(asc(bookings.startsAt), asc(bookings.id))
    .limit(limit + 1);
  return { rows: await withHosts(db, rows.slice(0, limit)), truncated: rows.length > limit };
}

/**
 * Day 30: the hosts of the team meetings in a list, in ONE query for the whole
 * page (not one per row). Organizer first, then by name.
 */
async function withHosts(db: Database, rows: Omit<HostBookingRow, "hosts">[]): Promise<HostBookingRow[]> {
  const teamIds = rows.filter((r) => r.team).map((r) => r.id);
  const hosts =
    teamIds.length === 0
      ? []
      : await db
          .select({ bookingId: bookingHosts.bookingId, id: user.id, name: user.name })
          .from(bookingHosts)
          .innerJoin(user, eq(user.id, bookingHosts.hostId))
          .where(inArray(bookingHosts.bookingId, teamIds))
          .orderBy(asc(user.name));
  return rows.map((r) => {
    if (!r.team) return { ...r, hosts: [] };
    const mine = hosts.filter((h) => h.bookingId === r.id).map(({ id, name }) => ({ id, name }));
    return {
      ...r,
      hosts: [...mine.filter((h) => h.id === r.hostId), ...mine.filter((h) => h.id !== r.hostId)],
    };
  });
}

/**
 * One booking, in full, if this user is one of its hosts (Day 21: the MCP get_booking tool).
 * Another host's booking and a made-up id look the same: null.
 */
export async function getHostBooking(
  db: Database,
  hostId: string,
  bookingId: string,
): Promise<HostBookingRow | null> {
  if (!z.uuid().safeParse(bookingId).success) return null;
  const [row] = await hostBookingQuery(db).where(and(eq(bookings.id, bookingId), hostedBy(hostId)));
  return row ? ((await withHosts(db, [row]))[0] ?? null) : null;
}

export async function cancelBookingAsHost(
  db: Database,
  hostId: string,
  bookingId: string,
  reason: string | null,
  now: Date,
  /** Day 24: the host is cancelling through an AI assistant (MCP): recorded for the emails and the page. */
  options: { byAssistant?: { clientId: string } } = {},
): Promise<{ ok: true; sequence: number } | { ok: false; error: ManageError }> {
  if (!z.uuid().safeParse(bookingId).success) return { ok: false, error: "not_found" };
  const [row] = await db
    .update(bookings)
    .set({
      status: "cancelled",
      cancelledAt: now,
      cancelledBy: "host",
      cancellationReason: reason,
      changedByClient: options.byAssistant?.clientId ?? null,
      // Day 30: which host: any host of a team meeting may cancel it, and the others are told who.
      changedByHostId: hostId,
      sequence: sql`${bookings.sequence} + 1`,
    })
    .where(and(eq(bookings.id, bookingId), hostedBy(hostId), changeable(now)))
    .returning({ sequence: bookings.sequence });
  if (row) return { ok: true, sequence: row.sequence };
  const [exists] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), hostedBy(hostId)));
  // Another host's booking looks exactly like a missing one.
  return { ok: false, error: exists ? "not_changeable" : "not_found" };
}

/**
 * One booking's full details, if this user is one of its hosts (Day 24; Day 30: any host of a team
 * meeting). Anyone else's booking and a made-up id: null.
 */
export async function getHostBookingDetails(
  db: Database,
  hostId: string,
  bookingId: string,
): Promise<BookingDetails | null> {
  if (!z.uuid().safeParse(bookingId).success) return null;
  const [row] = await selectDetails(db).where(and(eq(bookings.id, bookingId), hostedBy(hostId)));
  return row ? withTeamHosts(db, row) : null;
}

/**
 * Day 24: the host moves one of their bookings (over MCP; the Move button since
 * Day 25). The same core as the guest's reschedule, so the same rules: the new
 * time must be one a guest could pick, the booking must still be confirmed and
 * not started. Found by id AND host in the WHERE clause. Day 30: any host of a
 * team meeting may move it; who did is recorded for the emails.
 */
export async function rescheduleBookingAsHost(
  db: Database,
  hostId: string,
  bookingId: string,
  newStart: Date,
  now: Date,
  options: MoveOptions & { byAssistant?: { clientId: string } } = {},
): Promise<RescheduleResult> {
  if (!z.uuid().safeParse(bookingId).success) return { ok: false, error: "not_found" };
  return moveBooking(
    db,
    (d) => getHostBookingDetails(d, hostId, bookingId),
    newStart,
    now,
    options,
    () => ({
      rescheduledBy: "host",
      changedByClient: options.byAssistant?.clientId ?? null,
      changedByHostId: hostId,
    }),
  );
}

/**
 * Day 25: the host marks that the guest didn't show up, or takes it back.
 * Only a confirmed meeting that has ENDED can be marked: before then nobody
 * knows. One UPDATE with every condition in the WHERE, like cancelling: no
 * "read, check, then write" gap. No email: it's the host's own note.
 */
export async function setNoShow(
  db: Database,
  hostId: string,
  bookingId: string,
  noShow: boolean,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: ManageError }> {
  if (!z.uuid().safeParse(bookingId).success) return { ok: false, error: "not_found" };
  const [row] = await db
    .update(bookings)
    // Marking again keeps the first time it was marked.
    .set({ noShowAt: noShow ? sql`coalesce(${bookings.noShowAt}, ${now.toISOString()}::timestamptz)` : null })
    .where(
      and(
        eq(bookings.id, bookingId),
        hostedBy(hostId),
        eq(bookings.status, "confirmed"),
        lte(bookings.endsAt, now),
      ),
    )
    .returning({ id: bookings.id });
  if (row) return { ok: true };
  const [exists] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), hostedBy(hostId)));
  // Another host's booking looks exactly like a missing one.
  return { ok: false, error: exists ? "not_changeable" : "not_found" };
}

/**
 * Confirmed bookings that overlap [from, to), for the dashboard's week view.
 * Overlap, not "starts inside": a meeting from 23:30 to 00:30 belongs to both days.
 * Scoped to the host like every other host query.
 */
export async function listHostBookingsBetween(
  db: Database,
  hostId: string,
  range: { start: Date; end: Date },
): Promise<{ startsAt: Date; endsAt: Date }[]> {
  return db
    .select({ startsAt: bookings.startsAt, endsAt: bookings.endsAt })
    .from(bookings)
    .where(
      and(
        hostedBy(hostId),
        eq(bookings.status, "confirmed"),
        lt(bookings.startsAt, range.end),
        gt(bookings.endsAt, range.start),
      ),
    )
    .orderBy(asc(bookings.startsAt));
}
