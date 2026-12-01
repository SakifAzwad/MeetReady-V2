import { formatDateKey, formatTime } from "@/lib/scheduling/calendar";
import { dateKeyInZone } from "@/lib/scheduling/time";
import type { BookingChange } from "../email/notifications";
import type { PushMessage } from "./fcm";

/*
 * What a push notification says (Day 36). Short, on the host's own clock, and
 * only what a lock screen can safely show: the meeting type, the guest's name
 * and the time. Never the guest's notes, answers or a cancellation reason: the
 * text passes through Google (FCM) and sits on a lock screen. The app shows the
 * rest after a tap, behind the host's sign-in.
 */

export type PushBooking = {
  id: string;
  sequence: number;
  eventTitle: string;
  guestName: string;
  startsAt: Date;
};

/** "Tue 1 Dec, 3:00 PM" on the given clock. */
export function shortWhen(instant: Date, timeZone: string): string {
  return `${formatDateKey(dateKeyInZone(instant, timeZone), "short")}, ${formatTime(instant, timeZone)}`;
}

export function composePush(
  b: PushBooking,
  change: BookingChange,
  timeZone: string,
  fid: string,
): PushMessage {
  const when = shortWhen(b.startsAt, timeZone);
  const [title, body] =
    change.kind === "created"
      ? [`New booking: ${b.eventTitle}`, `${b.guestName}, ${when}`]
      : change.kind === "rescheduled"
        ? [`Moved: ${b.eventTitle}`, `${b.guestName}, now ${when}`]
        : [`Cancelled: ${b.eventTitle}`, `${b.guestName}, ${when}`];
  return {
    fid,
    title,
    body,
    // The app opens /bookings/{bookingId} on a tap; `change` lets it word the in-app banner.
    data: { bookingId: b.id, change: change.kind },
    tag: `booking-${b.id}-${b.sequence}`,
  };
}
