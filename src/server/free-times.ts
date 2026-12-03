import type { Slot } from "@/lib/scheduling/generate-slots";
import { subtractInterval, type Interval } from "@/lib/scheduling/intervals";
import type { Database } from "@/db/types";
import {
  busyByHost,
  busyLoadRange,
  getBookingCalendar,
  hostsBusyTimes,
  type PublicEventType,
} from "./booking";
import { CalendarUnavailableError, type ExternalBusy } from "./calendar/busy";

/*
 * Day 39: the free times of an event type, the way every screen that shows them works them out. Before, the
 * same steps lived in three places (the booking page's /api/slots, the booking assistant's search, MCP's
 * find_free_times), and the mobile app's Move screen would have been a fourth. One answer, one code path
 * (Day 32): a rule fixed here is fixed for all of them.
 *
 *   1. The hosts' Google busy times (cached: showing times may be a minute old; booking and moving re-check
 *      Google live, under the lock).
 *      - collective (or personal): everyone's, and ONE unreadable calendar means no answer, because a team
 *        meeting needs every host free;
 *      - round-robin: each host's apart, and a host whose calendar can't be read just sits out (Day 31).
 *   2. Moving a booking: its own time, and its own Google event, mustn't hide the times around it.
 *   3. Rules, bookings, buffers, notice: getBookingCalendar (Day 1's generateSlots underneath).
 *
 * Moving? Pass the event type from eventTypeForBooking (the MEETING's hosts, Day 30), not the type's current
 * host list.
 */

export type FreeTimesOptions = {
  /** The booking being moved: its time is freed, and it doesn't count as a booking. */
  moving?: { id: string; startsAt: Date; endsAt: Date };
};

export type FreeTimes =
  | { ok: true; slots: Slot[]; windows: Interval[] }
  /** No Google answer and no usable copy: showing times we can't check would only lead to refusals. */
  | { ok: false; error: "calendar_unavailable" };

export async function findFreeTimes(
  db: Database,
  calendar: ExternalBusy,
  eventType: PublicEventType,
  range: Interval,
  now: Date,
  options: FreeTimesOptions = {},
): Promise<FreeTimes> {
  const own = options.moving ? { start: options.moving.startsAt, end: options.moving.endsAt } : null;
  const excludeBookingId = options.moving?.id;
  const load = busyLoadRange(range);

  if (eventType.kind === "round_robin") {
    const { byHost, readable } = await busyByHost(calendar, eventType.hosts, load, "cached");
    if (readable.length === 0) return { ok: false, error: "calendar_unavailable" };
    if (own) for (const [id, busy] of byHost) byHost.set(id, subtractInterval(busy, own));
    const { slots, windows } = await getBookingCalendar(db, { ...eventType, hosts: readable }, range, now, {
      externalBusyByHost: byHost,
      ...(excludeBookingId ? { excludeBookingId } : {}),
    });
    return { ok: true, slots, windows };
  }

  let externalBusy: Interval[];
  try {
    externalBusy = await hostsBusyTimes(calendar, eventType.hosts, load, "cached");
  } catch (error) {
    if (error instanceof CalendarUnavailableError) return { ok: false, error: "calendar_unavailable" };
    throw error;
  }
  if (own) externalBusy = subtractInterval(externalBusy, own);
  const { slots, windows } = await getBookingCalendar(db, eventType, range, now, {
    externalBusy,
    ...(excludeBookingId ? { excludeBookingId } : {}),
  });
  return { ok: true, slots, windows };
}
