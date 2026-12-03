import { z } from "zod";
import { MAX_FREE_TIMES_DAYS, MAX_RANGE_DAYS } from "@/lib/api";

/*
 * The API's shapes, written once (Day 33). The same Zod schemas validate input,
 * type the handlers, and become the OpenAPI document's components
 * (openapi.ts), so the published contract can't drift from the code.
 *
 * Conventions, for the app and for anyone reading the spec:
 *  - Times are UTC instants in ISO 8601 ("2026-12-01T09:00:00.000Z"). The app
 *    shows them on the host's clock (`timeZone` from /me). Machines get
 *    values, not sentences: unlike the MCP tools, nothing is pre-formatted.
 *  - Lists come wrapped in an object ({ bookings: [...] }), never a bare
 *    array, so a field can be added later without breaking anyone.
 *  - A field that can be empty is present and null, not missing (a Dart
 *    model then has one shape).
 */

type Meta = { id: string; description?: string };
/** What the API returns (exported as the schemas' OUTPUT: after transforms). */
export const responseSchemas = z.registry<Meta>();
/** What the API accepts (exported as INPUT: what a client sends, before transforms). */
export const requestSchemas = z.registry<Meta>();

const instant = z.iso.datetime().describe("A UTC instant, ISO 8601.");
const id = z.uuid();

export const meSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.email(),
    username: z.string().nullable().describe("Null until the host picks a booking link (onboarding)."),
    timeZone: z.string().describe("IANA timezone of the host's clock, e.g. Asia/Dhaka."),
    image: z.string().nullable(),
  })
  .register(responseSchemas, { id: "Me", description: "The signed-in host." });

export const eventTypeSchema = z
  .object({
    id,
    slug: z.string(),
    title: z.string(),
    durationMinutes: z.int(),
    location: z.enum(["google_meet", "zoom", "phone", "in_person"]),
    color: z.string().describe("The host's colour for this meeting type, #rrggbb."),
    active: z.boolean().describe("Switched-off types can't be booked."),
    bookingUrl: z.url().nullable().describe("The public booking page. Null before onboarding."),
  })
  .register(responseSchemas, { id: "EventType", description: "One of the host's own meeting types." });

export const eventTypeListSchema = z
  .object({ eventTypes: z.array(eventTypeSchema) })
  .register(responseSchemas, { id: "EventTypeList" });

const personSchema = z.object({ id: z.string(), name: z.string() });

export const bookingSummarySchema = z
  .object({
    id,
    start: instant,
    end: instant,
    status: z.enum(["confirmed", "cancelled"]),
    title: z.string().describe("The meeting type's title."),
    color: z.string(),
    guest: z.object({ name: z.string(), email: z.email(), timeZone: z.string() }),
    team: z
      .object({ name: z.string(), slug: z.string() })
      .nullable()
      .describe("The team, for a team meeting."),
    hosts: z
      .array(personSchema)
      .describe("Everyone hosting a team meeting, organizer first. Empty for a personal booking."),
    organizerId: z.string().describe("The host whose Google Calendar holds the event."),
    meetUrl: z.url().nullable(),
    rescheduled: z.boolean(),
    noShow: z.boolean().describe("The host marked that the guest didn't show up."),
    hasNotes: z.boolean().describe("The guest left notes or answers (shown in the booking's details)."),
    hasBrief: z.boolean().describe("An AI brief was written from the guest's answers."),
  })
  .register(responseSchemas, { id: "BookingSummary", description: "A booking in a list." });

export const bookingListSchema = z
  .object({
    bookings: z.array(bookingSummarySchema),
    truncated: z.boolean().describe("More bookings fall in the range than were returned: ask for less."),
  })
  .register(responseSchemas, { id: "BookingList" });

export const bookingSchema = bookingSummarySchema
  .extend({
    notes: z.string().nullable().describe("Written by the guest."),
    answers: z
      .array(z.object({ question: z.string(), answer: z.string() }))
      .describe("The guest's answers to the host's questions, in the host's order."),
    brief: z
      .object({ summary: z.string(), agenda: z.array(z.string()), prepare: z.array(z.string()) })
      .nullable()
      .describe('Written by AI from the guest\'s answers: show it labelled as such ("Written by AI").'),
    cancelledBy: z.enum(["host", "guest"]).nullable(),
    cancellationReason: z.string().nullable(),
    bookedThrough: z
      .string()
      .nullable()
      .describe("The assistant the host booked it through (e.g. Claude). Null: the guest booked it."),
    actions: z
      .object({
        cancel: z.boolean().describe("Confirmed and not started yet."),
        markNoShow: z.boolean().describe("Confirmed and over: the no-show mark can be set or removed."),
        move: z
          .boolean()
          .describe(
            "Day 39. Confirmed and not started yet: the host can move it (free-times, then move). If its meeting type is switched off, free-times says so (not_changeable).",
          ),
      })
      .describe("What the host can do now. The server's rules, so the app doesn't repeat them."),
  })
  .register(responseSchemas, { id: "Booking", description: "One booking, in full." });

// ─── Input ──────────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60_000;

/** Day 39: free times for moving a booking, as UTC instants. */
export const freeTimesSchema = z
  .object({
    durationMinutes: z.int().describe("How long the meeting is: a time's end is its start plus this."),
    slots: z
      .array(z.object({ start: instant, end: instant }))
      .describe(
        "Every time the meeting can move to in the range, in order: the meeting type's rules, every host's other meetings and Google Calendar, with this booking's own time freed.",
      ),
  })
  .register(responseSchemas, { id: "FreeTimes", description: "Where a booking can move to." });

/** A from/to query of instants (offset required), `to` after `from`, at most `maxDays` apart. */
function rangeSchema(maxDays: number) {
  return z
    .object({
      from: z.iso
        .datetime({ offset: true })
        .describe("Start of the range (inclusive), ISO 8601 with an offset."),
      to: z.iso.datetime({ offset: true }).describe("End of the range (exclusive)."),
    })
    .transform(({ from, to }) => ({ from: new Date(from), to: new Date(to) }))
    .refine(({ from, to }) => to > from, { message: "`to` must be after `from`.", path: ["to"] })
    .refine(({ from, to }) => to.getTime() - from.getTime() <= maxDays * DAY_MS, {
      message: `The range can cover at most ${maxDays} days.`,
      path: ["to"],
    });
}

export const freeTimesRangeSchema = rangeSchema(MAX_FREE_TIMES_DAYS);

export const moveBodySchema = z
  .object({
    start: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s))
      .describe("The new start: one of free-times' `slots[].start`. ISO 8601 with an offset."),
  })
  .register(requestSchemas, { id: "MoveRequest" });

export const bookingRangeSchema = rangeSchema(MAX_RANGE_DAYS);

export const cancelBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500)
      .nullish()
      .transform((r) => r || null)
      .describe("Shown to the guest in their email. Leave out or null for none."),
  })
  .register(requestSchemas, { id: "CancelRequest" });

/**
 * Day 36: a phone that gets push notifications. Keyed by the app's install id
 * (in the path); the FID goes in the body, never in a URL (URLs end up in
 * request logs, and the FID is a long-lived address for the phone).
 */
export const installIdSchema = z.uuid();

export const deviceBodySchema = z
  .object({
    fid: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .describe("This install's Firebase Installation ID (FID), from firebase_messaging's onRegistered."),
  })
  .register(requestSchemas, { id: "DeviceRequest" });

export const deviceSchema = z
  .object({
    installId: z.uuid(),
    updatedAt: instant,
  })
  .register(responseSchemas, { id: "Device", description: "A phone registered for push notifications." });

export const problemSchema = z
  .object({
    type: z.string().describe("urn:meetready:problem:<code>"),
    title: z.string(),
    status: z.int(),
    detail: z.string(),
    code: z
      .enum([
        "missing_token",
        "invalid_token",
        "insufficient_scope",
        "invalid_request",
        "not_found",
        "not_changeable",
        "slot_unavailable",
        "calendar_unavailable",
        "rate_limited",
        "internal",
      ])
      .describe("What went wrong, for code to switch on. Stable; `detail` is for people and may change."),
    errors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .describe("For invalid_request: each problem with the input."),
  })
  .register(responseSchemas, { id: "Problem", description: "An error, as RFC 9457 problem details." });

export type Me = z.infer<typeof meSchema>;
export type ApiEventType = z.infer<typeof eventTypeSchema>;
export type BookingSummary = z.infer<typeof bookingSummarySchema>;
export type ApiBooking = z.infer<typeof bookingSchema>;
export type ProblemCode = z.infer<typeof problemSchema>["code"];
export type ApiDevice = z.infer<typeof deviceSchema>;
export type ApiFreeTimes = z.infer<typeof freeTimesSchema>;
