import { describe, expect, it } from "vitest";
import { composePush, shortWhen } from "./notifications";

/* Day 36: what the lock screen says. */

const booking = {
  id: "b1",
  sequence: 2,
  eventTitle: "Intro call",
  guestName: "Ada Lovelace",
  startsAt: new Date("2026-12-01T09:00:00Z"), // 3 PM in Dhaka, 9 AM in London
};

describe("push text (Day 36)", () => {
  it("says what happened, to which meeting, with whom and when, on the host's clock", () => {
    const created = composePush(booking, { kind: "created" }, "Asia/Dhaka", "tok");
    expect(created.title).toBe("New booking: Intro call");
    expect(created.body).toMatch(/^Ada Lovelace, Tue 1 Dec, 3:00\sPM$/);

    const moved = composePush(
      booking,
      { kind: "rescheduled", previousStartsAt: new Date() },
      "Europe/London",
      "tok",
    );
    expect(moved.title).toBe("Moved: Intro call");
    expect(moved.body).toMatch(/^Ada Lovelace, now Tue 1 Dec, 9:00\sAM$/);

    expect(composePush(booking, { kind: "cancelled" }, "Asia/Dhaka", "tok").title).toBe(
      "Cancelled: Intro call",
    );
  });

  it("carries the booking id for the tap, and a tag per change so a resend replaces itself", () => {
    const message = composePush(booking, { kind: "created" }, "Asia/Dhaka", "tok");
    expect(message.data).toEqual({ bookingId: "b1", change: "created" });
    expect(message.tag).toBe("booking-b1-2");
    expect(message.fid).toBe("tok");
  });

  it("the date is the host's, even when it's another day in UTC", () => {
    // 20:00 UTC on Mon 30 Nov is 2 AM on Tuesday in Dhaka.
    expect(shortWhen(new Date("2026-11-30T20:00:00Z"), "Asia/Dhaka")).toMatch(/^Tue 1 Dec, 2:00\sAM$/);
  });
});
