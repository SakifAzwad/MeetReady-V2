import type { EventInfo } from "@/app/[username]/[slug]/facts-panel";
import { locationText } from "./booking-format";

/*
 * Day 30: what the booking widget needs to MOVE an existing booking, from the
 * booking itself. A personal booking is the host's page (username + slug); a
 * team meeting is the team's page, with the MEETING's hosts in the facts panel
 * (organizer first), the same people the slots API and the move check use.
 * A plain module, not a "use client" one: server pages call it (Day 6 rule).
 */
type MovableBooking = {
  hostUsername: string | null;
  eventSlug: string;
  eventTitle: string;
  durationMinutes: number;
  hostName: string;
  organizerName: string;
  hostTimeZone: string;
  locationType: Parameters<typeof locationText>[0]["locationType"];
  locationValue: string | null;
  meetUrl: string | null;
  team: { slug: string; name: string } | null;
  coHosts?: { name: string; timeZone: string }[];
};

export function bookingEventInfo(b: MovableBooking): EventInfo {
  const common = {
    username: b.hostUsername ?? "",
    slug: b.eventSlug,
    title: b.eventTitle,
    description: null,
    durationMinutes: b.durationMinutes,
    hostTimeZone: b.hostTimeZone,
    locationLabel: locationText(b),
  };
  if (!b.team) return { ...common, hostName: b.organizerName };
  const hosts = [
    { name: b.organizerName, timeZone: b.hostTimeZone },
    ...(b.coHosts ?? []).map((h) => ({ name: h.name, timeZone: h.timeZone })),
  ];
  return {
    ...common,
    // For a team, sentences name the team ("You're booked with Acme Sales"), as on its booking page. A team
    // meeting with ONE host (round-robin, Day 31) is a meeting with that person, so they're named instead.
    hostName: hosts.length === 1 ? b.organizerName : b.team.name,
    // Always kept for a team meeting, even with one host: it's what sends the widget's requests to the
    // TEAM's event type (/api/slots?team=…). Without it they went to the organizer's own (Day 31 story 6).
    team: { ...b.team, hosts },
  };
}
