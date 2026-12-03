import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { slotsQuerySchema } from "@/lib/validation/booking";
import { eventTypeForBooking, resolveEventType } from "@/server/booking";
import { calendarBusy } from "@/server/calendar";
import { findFreeTimes } from "@/server/free-times";
import { getSession } from "@/server/auth/session";
import { getBookingByToken, getHostBookingDetails } from "@/server/manage-booking";
import { ipOf, rateLimit, tooManyRequests } from "@/server/rate-limit";

/**
 * GET /api/slots?username=sakif&slug=intro&from=<ISO>&to=<ISO>
 *     (Day 29: or ?team=acme&slug=demo for a team's collective event type)
 * -> { slots: [{ start, end }], windows: [{ start, end }] } as UTC ISO strings.
 *
 * A route handler, not a server action: reads should be GET (cacheable,
 * can run in parallel, safe to retry). Server actions are POST and queue
 * one after another. Public: no session; only active event types of
 * onboarded hosts are visible. (One exception, Day 25: `move=<bookingId>` reads
 * the session, to let a host's own booking free its time on the Move page.)
 *
 * Rate limit (Day 14): 60 per minute per IP, checked first. Each call
 * computes a month of availability; a page load makes one or two.
 */
export async function GET(request: NextRequest) {
  const limited = await rateLimit([["slots", ipOf(request.headers)]]);
  if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

  const parsed = slotsQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) {
    return Response.json({ error: z.flattenError(parsed.error).fieldErrors }, { status: 400 });
  }
  const { from, to, reschedule, move } = parsed.data;

  let eventType = await resolveEventType(db, parsed.data);
  if (!eventType) return Response.json({ error: "Not found" }, { status: 404 });

  // Rescheduling: the guest's own booking (proved by its token, and only if it
  // belongs to this event type) mustn't block the times around it.
  let ownBooking: { id: string; startsAt: Date; endsAt: Date } | undefined;
  // Day 25, the host's Move page: the same, but proved by the session. The lookup is scoped to the signed-in
  // user (one of the booking's hosts, Day 30), so anyone else's booking id frees nothing. The session is
  // read only for `move`.
  if (reschedule || move) {
    const session = move ? await getSession() : null;
    const own = reschedule
      ? await getBookingByToken(db, reschedule)
      : session
        ? await getHostBookingDetails(db, session.user.id, move!)
        : null;
    if (own && own.eventTypeId === eventType.id && own.status === "confirmed") {
      ownBooking = { id: own.id, startsAt: own.startsAt, endsAt: own.endsAt };
      // Day 30: a move needs the MEETING's hosts free, not the event type's current list (someone
      // added to a team event type since isn't in this meeting). Same rule as the move itself.
      eventType = (await eventTypeForBooking(db, own)) ?? eventType;
    }
  }

  // Day 39: the same steps as every other screen that shows free times (src/server/free-times.ts): the hosts'
  // Google Calendars (cached for a minute; booking re-checks them live), every host's for a collective team
  // type, each apart for round-robin, and the moved booking's own time freed.
  const free = await findFreeTimes(db, calendarBusy, eventType, { start: from, end: to }, new Date(), {
    ...(ownBooking ? { moving: ownBooking } : {}),
  });
  if (!free.ok) return calendarUnavailable();
  return slotsResponse(free.slots, free.windows);
}

type Span = { start: Date; end: Date };
const iso = (i: Span) => ({ start: i.start.toISOString(), end: i.end.toISOString() });

function slotsResponse(slots: Span[], windows: Span[]) {
  return Response.json(
    // windows: the host's working hours (for the daylight band), not free time.
    { slots: slots.map(iso), windows: windows.map(iso) },
    // Availability changes with every booking; never serve a stale copy.
    { headers: { "Cache-Control": "no-store" } },
  );
}

function calendarUnavailable() {
  return Response.json(
    { error: "Calendar unavailable" },
    { status: 503, headers: { "Retry-After": "30", "Cache-Control": "no-store" } },
  );
}
