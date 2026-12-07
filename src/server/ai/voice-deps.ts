import "server-only";
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { db } from "@/db";
import { env } from "@/lib/env";
import { scrubError } from "@/lib/monitoring";
import { calendarBusy } from "@/server/calendar";
import { jobs } from "@/server/jobs";
import { rateLimit } from "@/server/rate-limit";
import { groq } from ".";
import { TRANSCRIPTION_MODEL, type VoiceDeps } from "./voice-command";

/*
 * The real wiring for the host's voice assistant (Day 40). In its own file, not index.ts: it needs the
 * background jobs, and the jobs import index.ts (the brief), so wiring it there would be an import cycle.
 */

/** Whether the dashboard offers the voice assistant (no key = no card: nothing to call). */
export const voiceEnabled = groq !== null;

export const voiceDeps: VoiceDeps = {
  db,
  transcriber: groq ? groq.transcription(TRANSCRIPTION_MODEL) : null,
  model: groq ? groq(env.AI_VOICE_MODEL) : null,
  modelId: env.AI_VOICE_MODEL,
  appUrl: new URL(env.BETTER_AUTH_URL).origin,
  secret: env.BETTER_AUTH_SECRET,
  // App-wide first, like the booking assistant: once the day's budget is spent, a host's own isn't touched.
  limit: (hostId) =>
    rateLimit([
      ["ai_voice_all", "all"],
      ["ai_voice_host", hostId],
    ]),
  busyTimes: (hostId, range) => calendarBusy.busyTimes(hostId, range, "cached"),
  calendar: calendarBusy,
  // Same as the Move and Cancel buttons: Google first, then the emails, after the response.
  onChanged: (change) => after(() => jobs.bookingChanged(change)),
  // AI SDK errors carry the request (the transcript, guests' names): only a scrubbed copy is reported.
  report: (error) => Sentry.captureException(scrubError(error), { tags: { area: "ai-voice" } }),
};
