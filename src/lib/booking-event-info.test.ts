import { describe, expect, it } from "vitest";
import { bookingEventInfo } from "./booking-event-info";
import { ownerOf, shortName } from "./booking-owner";

/*
 * Day 31 story 6: what the booking widget gets to MOVE an existing booking. Where its requests go (ownerOf)
 * and how its sentences name the host (shortName) are two different questions; a one-host team meeting
 * (round-robin) must still go to the TEAM's event type, while naming the person.
 */
const base = {
  hostUsername: "ada",
  eventSlug: "demo",
  eventTitle: "Demo",
  durationMinutes: 30,
  hostName: "Ada Lovelace",
  organizerName: "Ada Lovelace",
  hostTimeZone: "Asia/Dhaka",
  locationType: "zoom" as const,
  locationValue: "https://zoom.us/j/1",
  meetUrl: null,
  team: null,
};

describe("bookingEventInfo", () => {
  it("a personal booking: the host's page and name", () => {
    const e = bookingEventInfo(base);
    expect(ownerOf(e)).toEqual({ username: "ada" });
    expect(shortName(e)).toBe("Ada");
  });

  it("a round-robin meeting (one host): the TEAM's event type, but sentences name the person", () => {
    const e = bookingEventInfo({ ...base, team: { slug: "acme", name: "Acme Sales" }, coHosts: [] });
    expect(ownerOf(e)).toEqual({ team: "acme" }); // not { username: "ada" }: Ada has no "demo" of her own
    expect(e.hostName).toBe("Ada Lovelace");
    expect(shortName(e)).toBe("Ada");
  });

  it("a collective meeting: the team's event type and name, with every host", () => {
    const e = bookingEventInfo({
      ...base,
      hostName: "Ada Lovelace and Grace Hopper",
      team: { slug: "acme", name: "Acme Sales" },
      coHosts: [{ name: "Grace Hopper", timeZone: "Europe/London" }],
    });
    expect(ownerOf(e)).toEqual({ team: "acme" });
    expect(shortName(e)).toBe("Acme Sales");
    expect(e.team!.hosts.map((h) => h.name)).toEqual(["Ada Lovelace", "Grace Hopper"]);
  });
});
