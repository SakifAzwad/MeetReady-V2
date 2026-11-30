import type { LanguageModel } from "ai";
import { aiCalls } from "@/db/schema";
import type { Database } from "@/db/types";
import type { Interval } from "@/lib/scheduling/intervals";
import {
  busyByHost,
  busyLoadRange,
  getBookingCalendar,
  hostsBusyTimes,
  resolveEventType,
  type PublicEventType,
} from "../booking";
import type { ExternalBusy } from "../calendar/busy";
import type { LimitResult } from "../rate-limit/limits";
import { runAssistant } from "./assistant";

/*
 * One request to the booking assistant, end to end (Day 19): find the event
 * type from the page, check our budget, run the assistant over our real slot
 * function, log the call. The server action calls this; tests call it with a
 * fake model.
 */

export type AskDeps = {
  db: Database;
  /** Null when no API key is set: the assistant is off (the page doesn't show it). */
  model: LanguageModel | null;
  modelId: string;
  /**
   * Per-host (or, Day 32, per-team) and app-wide budgets (the per-IP limit is checked first, by the action).
   * A team's page has its own budget: it doesn't spend its organizer's.
   */
  limit: (page: { hostId: string } | { teamId: string }) => Promise<LimitResult>;
  /** The host's Google Calendar busy times (the same cached read the times grid uses). */
  busyTimes: (hostId: string, range: Interval) => Promise<Interval[]>;
  report: (error: unknown) => void;
  /** Milliseconds, for timing the call. Tests pass a fake. */
  clock?: () => number;
};

/** A host's page (username) or, Day 32, a team's (team): exactly one, checked by the request schema. */
export type AskInput = { username?: string; team?: string; slug: string; message: string; timeZone: string };

export type AskResult =
  | {
      ok: true;
      reply: string;
      /** Up to three suggestions, from the tool's results (ISO instants). */
      slots: { start: string; end: string }[];
      /** The timezone the guest asked in, which may differ from their device's ("I'm in London"). */
      timeZone: string;
    }
  | { ok: false; error: "not_found" | "unavailable" | "failed" }
  | { ok: false; error: "rate_limited"; retryAfterSeconds: number };

export const ASSISTANT_FEATURE = "booking_assistant";

export async function askAssistant(deps: AskDeps, input: AskInput, now: Date): Promise<AskResult> {
  const eventType = await resolveEventType(deps.db, input);
  if (!eventType) return { ok: false, error: "not_found" };
  if (!deps.model) return { ok: false, error: "unavailable" };
  const limited = await deps.limit(
    eventType.team ? { teamId: eventType.team.id } : { hostId: eventType.hostId },
  );
  if (!limited.ok) return { ok: false, error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds };

  const clock = deps.clock ?? Date.now;
  const started = clock();
  const run = await runAssistant(
    deps.model,
    {
      eventTitle: eventType.title,
      durationMinutes: eventType.durationMinutes,
      hostName: eventType.team?.name ?? eventType.hostName,
      ...(eventType.kind && { team: eventType.kind === "round_robin" ? ("any" as const) : ("all" as const) }),
      guestTimeZone: input.timeZone,
    },
    input.message,
    (range) => findSlots(deps, eventType, range, now),
    now,
  );

  await deps.db.insert(aiCalls).values({
    feature: ASSISTANT_FEATURE,
    model: deps.modelId,
    // Day 32: a team's page is no one host's: logged under none (cost and failures are tracked per feature).
    hostId: eventType.team ? null : eventType.hostId,
    outcome: run.ok ? "ok" : "error",
    inputTokens: run.inputTokens ?? null,
    outputTokens: run.outputTokens ?? null,
    durationMs: Math.round(clock() - started),
  });

  if (!run.ok) {
    deps.report(run.error);
    return { ok: false, error: "failed" };
  }
  return {
    ok: true,
    reply: run.reply,
    slots: run.slots.map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString() })),
    timeZone: run.timeZone,
  };
}

/**
 * The same slots the times grid shows (/api/slots): rules, bookings, buffers, and Google Calendar. Day 32:
 * every host's, the way the team's own page reads them. Collective needs all of them, so one calendar that
 * can't be read throws (the tool tells the guest to try again); round-robin leaves that host out, and throws
 * only when nobody can be read.
 */
async function findSlots(deps: AskDeps, eventType: PublicEventType, range: Interval, now: Date) {
  const calendar: ExternalBusy = { busyTimes: (hostId, r) => deps.busyTimes(hostId, r) };
  const load = busyLoadRange(range);
  if (eventType.kind === "round_robin") {
    const { byHost, readable } = await busyByHost(calendar, eventType.hosts, load, "cached");
    if (readable.length === 0) throw new Error("No host's calendar can be read");
    return (
      await getBookingCalendar(deps.db, { ...eventType, hosts: readable }, range, now, {
        externalBusyByHost: byHost,
      })
    ).slots;
  }
  const externalBusy = await hostsBusyTimes(calendar, eventType.hosts, load, "cached");
  return (await getBookingCalendar(deps.db, eventType, range, now, { externalBusy })).slots;
}
