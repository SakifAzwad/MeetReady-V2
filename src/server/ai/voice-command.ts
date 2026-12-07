import type { LanguageModel } from "ai";
import { aiCalls } from "@/db/schema";
import type { Database } from "@/db/types";
import type { Interval } from "@/lib/scheduling/intervals";
import type { ExternalBusy } from "../calendar/busy";
import {
  cancelBookingAsHost,
  getHostBookingDetails,
  listHostBookings,
  rescheduleBookingAsHost,
} from "../manage-booking";
import type { BookingChangeNotice } from "../mcp/tools";
import type { LimitResult } from "../rate-limit/limits";
import { audioType, MAX_AUDIO_SECONDS, transcribe, type Transcriber } from "./transcribe";
import { describeProposal, planVoiceCommand, spokenTime, VOICE_LIST_LIMIT, type ProposalView } from "./voice";
import { openPlan, sealPlan } from "./voice-plan";

/*
 * The host's voice assistant end to end (Day 40), like ask.ts for the guest's:
 *
 *   audio → checks → budget → Whisper → planner → a spoken answer,
 *                                                  or ONE sealed proposal
 *   Confirm (a click) → open the seal → the same writes as the Move and
 *                       Cancel buttons → the same background job
 *
 * The host did it "by hand": they clicked Confirm on our own page seconds
 * after hearing and seeing exactly what would happen. So it's recorded like
 * the dashboard's buttons (no `byAssistant`): "Moved by you", the guest's
 * email "Sakif moved your meeting", and no "through Claude" receipt, which
 * exists for an assistant acting while the host may not be looking.
 */

export type VoiceDeps = {
  db: Database;
  /** Whisper. Null when no API key is set: voice is off (the card isn't shown). */
  transcriber: Transcriber | null;
  model: LanguageModel | null;
  modelId: string;
  appUrl: string;
  /** Seals the plan between the proposal and Confirm (BETTER_AUTH_SECRET; its own key label). */
  secret: string;
  /** App-wide and per-host budgets (LIMITS.ai_voice_all, ai_voice_host). */
  limit: (hostId: string) => Promise<LimitResult>;
  /** Cached Google busy times, for planning (like the booking page). */
  busyTimes: (hostId: string, range: Interval) => Promise<Interval[]>;
  /** Google read LIVE when confirming a move, fail closed (like the Move button). */
  calendar: ExternalBusy;
  /** After a change commits: Google Calendar and the emails, as a background job. */
  onChanged: (change: BookingChangeNotice) => void;
  report: (error: unknown) => void;
  /** Milliseconds, for timing calls. Tests pass a fake. */
  clock?: () => number;
};

export type VoiceHost = { id: string; name: string; timeZone: string };

/** 15 s of Opus at 32 kbps is about 60 KB; Safari's AAC is bigger. Far under Next's 1 MB action limit. */
export const MAX_AUDIO_BYTES = 512 * 1024;

export const TRANSCRIPTION_FEATURE = "voice_transcription";
export const VOICE_FEATURE = "voice_command";
export const TRANSCRIPTION_MODEL = "whisper-large-v3-turbo";

export type VoiceError = "unavailable" | "bad_audio" | "too_long" | "no_speech" | "failed";

export type VoiceCommandResult =
  | {
      ok: true;
      /** What Whisper heard: shown, so a misheard name is caught before anything is confirmed. */
      transcript: string;
      /** Read aloud, and shown. */
      speech: string;
      proposal: (ProposalView & { token: string }) | null;
    }
  | { ok: false; error: VoiceError; transcript?: string }
  | { ok: false; error: "rate_limited"; retryAfterSeconds: number };

export async function runVoiceCommand(
  deps: VoiceDeps,
  host: VoiceHost,
  audio: { bytes: Uint8Array; mediaType: string },
  now: Date,
): Promise<VoiceCommandResult> {
  if (!deps.transcriber || !deps.model) return { ok: false, error: "unavailable" };
  // The cheapest "no" first: nothing is counted or sent for audio we wouldn't accept.
  const type = audioType(audio.mediaType);
  if (!type || audio.bytes.length === 0) return { ok: false, error: "bad_audio" };
  if (audio.bytes.length > MAX_AUDIO_BYTES) return { ok: false, error: "too_long" };
  const limited = await deps.limit(host.id);
  if (!limited.ok) return { ok: false, error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds };

  const clock = deps.clock ?? Date.now;
  // Spellings for Whisper: the host's own name, and the guests and meetings they're likely to name.
  const upcoming = await listHostBookings(deps.db, host.id, "upcoming", now, VOICE_LIST_LIMIT);
  const words = [host.name, ...upcoming.flatMap((b) => [b.guestName, b.eventTitle])];

  let started = clock();
  const heard = await transcribe(deps.transcriber, audio.bytes, type, words);
  await deps.db.insert(aiCalls).values({
    feature: TRANSCRIPTION_FEATURE,
    model: TRANSCRIPTION_MODEL,
    hostId: host.id,
    outcome: heard.ok || heard.reason === "no_speech" ? "ok" : "error",
    durationMs: Math.round(clock() - started),
    audioSeconds: heard.ok || heard.reason === "no_speech" ? heard.seconds : null,
  });
  if (!heard.ok) {
    if (heard.reason === "no_speech") return { ok: false, error: "no_speech" };
    deps.report(heard.error);
    return { ok: false, error: "failed" };
  }
  // The browser stops at 15 s; a longer clip came from somewhere else. It's been transcribed (and billed), but
  // a long ramble isn't a command: refuse it rather than guess.
  if (heard.seconds > MAX_AUDIO_SECONDS + 1) return { ok: false, error: "too_long" };

  started = clock();
  const run = await planVoiceCommand(
    deps.model,
    {
      db: deps.db,
      appUrl: deps.appUrl,
      busyTimes: deps.busyTimes,
      // The command already passed the voice budget; the MCP per-call limit doesn't apply in-process.
      limit: async () => ({ ok: true }),
      now: () => now,
    },
    host.id,
    { hostName: host.name, timeZone: host.timeZone },
    heard.text,
    now,
  );
  await deps.db.insert(aiCalls).values({
    feature: VOICE_FEATURE,
    model: deps.modelId,
    hostId: host.id,
    outcome: run.ok ? "ok" : "error",
    inputTokens: run.ok ? (run.inputTokens ?? null) : null,
    outputTokens: run.ok ? (run.outputTokens ?? null) : null,
    durationMs: Math.round(clock() - started),
  });
  if (!run.ok) {
    deps.report(run.error);
    return { ok: false, error: "failed", transcript: heard.text };
  }

  if (run.proposal) {
    // Described from the booking as our database has it now, never from the model's words.
    const booking = await getHostBookingDetails(deps.db, host.id, run.proposal.bookingId);
    if (booking) {
      const view = describeProposal(run.proposal, booking, host.timeZone, now);
      return {
        ok: true,
        transcript: heard.text,
        speech: view.speech,
        proposal: { ...view, token: sealPlan(run.proposal, host.id, deps.secret, now) },
      };
    }
  }
  return {
    ok: true,
    transcript: heard.text,
    speech: run.reply || "Sorry, I didn't catch what to do. Try saying it another way.",
    proposal: null,
  };
}

export type ConfirmResult =
  | { ok: true; speech: string }
  | {
      ok: false;
      error: "expired" | "invalid" | "not_changeable" | "slot_unavailable" | "calendar_unavailable";
      speech: string;
    };

/**
 * The host clicked Confirm. Everything is checked again, now: the move under the hosts' locks with Google
 * read live (like the Move button); the cancel in one conditional UPDATE. Never throws for a known outcome.
 */
export async function confirmVoicePlan(
  deps: VoiceDeps,
  host: VoiceHost,
  token: string,
  now: Date,
): Promise<ConfirmResult> {
  const opened = openPlan(token, host.id, deps.secret, now);
  if (!opened.ok) {
    return opened.error === "expired"
      ? { ok: false, error: "expired", speech: "That plan expired. Say it again and I'll check it fresh." }
      : { ok: false, error: "invalid", speech: "That plan can't be used. Say it again." };
  }
  const plan = opened.plan;
  const booking = await getHostBookingDetails(deps.db, host.id, plan.bookingId);
  if (!booking) return { ok: false, error: "invalid", speech: "That meeting can't be found anymore." };
  const meeting = `${booking.eventTitle} with ${booking.guestName}`;
  const guest = booking.guestName.split(" ")[0] || booking.guestName;

  if (plan.kind === "move") {
    const done = {
      ok: true as const,
      speech: `Done. ${meeting} is now ${spokenTime(plan.start, host.timeZone, now)}. ${guest} gets an email.`,
    };
    // A second click, or a confirm that already went through: done, without a second job or email.
    if (booking.status === "confirmed" && booking.startsAt.getTime() === plan.start.getTime()) return done;
    const result = await rescheduleBookingAsHost(deps.db, host.id, plan.bookingId, plan.start, now, {
      calendar: deps.calendar,
    });
    if (result.ok) {
      deps.onChanged({
        bookingId: plan.bookingId,
        change: "rescheduled",
        sequence: result.sequence,
        previousStartsAt: result.previousStartsAt,
      });
      return done;
    }
    if (result.error === "calendar_unavailable") {
      return {
        ok: false,
        error: "calendar_unavailable",
        speech: "Your Google Calendar can't be read right now, so nothing was moved. Try again in a minute.",
      };
    }
    if (result.error === "slot_unavailable" || result.error === "slot_taken") {
      return {
        ok: false,
        error: "slot_unavailable",
        speech: "That time was just taken, so nothing was moved. Ask again for another time.",
      };
    }
    // Two confirms at once: the other one moved it.
    const after = await getHostBookingDetails(deps.db, host.id, plan.bookingId);
    if (after?.status === "confirmed" && after.startsAt.getTime() === plan.start.getTime()) return done;
    return {
      ok: false,
      error: "not_changeable",
      speech: "That meeting can't be moved now: it was cancelled or has started.",
    };
  }

  const done = { ok: true as const, speech: `Done. ${meeting} is cancelled. ${guest} gets an email.` };
  if (booking.status === "cancelled") return done;
  const result = await cancelBookingAsHost(deps.db, host.id, plan.bookingId, plan.reason, now);
  if (result.ok) {
    deps.onChanged({ bookingId: plan.bookingId, change: "cancelled", sequence: result.sequence });
    return done;
  }
  const after = await getHostBookingDetails(deps.db, host.id, plan.bookingId);
  if (after?.status === "cancelled") return done;
  return {
    ok: false,
    error: "not_changeable",
    speech: "That meeting can't be cancelled now: it has started.",
  };
}
