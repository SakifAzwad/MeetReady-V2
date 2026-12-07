import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiCalls, bookings, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { CalendarUnavailableError } from "@/server/calendar/google-api";
import { APP, book, SECRET, setupHost } from "@/test/booking-fixture";
import { createTestDb } from "@/test/db";
import { mockModelSteps, mockTranscriber } from "@/test/mock-model";
import {
  confirmVoicePlan,
  MAX_AUDIO_BYTES,
  runVoiceCommand,
  TRANSCRIPTION_FEATURE,
  VOICE_FEATURE,
  type VoiceDeps,
} from "./voice-command";
import { PLAN_TTL_MS } from "./voice-plan";

/*
 * Day 40: the voice command end to end on a real (in-memory) Postgres: audio
 * in (a fake Whisper), a fake model planning with the real tool functions, the
 * sealed plan, and Confirm doing the real move or cancel. Same fixture as the
 * planner's tests: "now" is Wed 18 Nov, 4 PM in Dhaka; Ada is Thursday 26 Nov
 * at 2 PM Dhaka (08:00 UTC).
 */

const NOW = new Date("2026-11-18T10:00:00Z");
const LONG_AGO = new Date("2026-11-01T00:00:00Z");
const ADA = new Date("2026-11-26T08:00:00Z");
const FRIDAY_9AM = new Date("2026-11-27T03:00:00Z");
const HOST = { id: "host", name: "Sakif Azwad", timeZone: "Asia/Dhaka" };
const AUDIO = { bytes: new Uint8Array(2_000), mediaType: "audio/webm;codecs=opus" };

let db: Database;
let adaId: string;

beforeEach(async () => {
  db = await createTestDb();
  await setupHost(db);
  adaId = (await book(db, ADA, LONG_AGO)).booking.id;
}, 30_000);

const moveScript = () => [
  {
    tool: "proposeMove",
    input: { bookingId: adaId, date: "2026-11-27", earliest: "09:00", latest: "09:00" },
  },
];

function deps(over: Partial<VoiceDeps> = {}) {
  let t = 0;
  const d: VoiceDeps = {
    db,
    transcriber: mockTranscriber("Move my Thursday call with Ada to Friday at 9", 4),
    model: mockModelSteps(moveScript()),
    modelId: "mock-model",
    appUrl: APP,
    secret: SECRET,
    limit: vi.fn(async () => ({ ok: true }) as const),
    busyTimes: vi.fn(async () => []),
    calendar: { busyTimes: vi.fn(async () => []) },
    onChanged: vi.fn(),
    report: vi.fn(),
    clock: () => (t += 400),
    ...over,
  };
  return d;
}

const row = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!;
const calls = () => db.select().from(aiCalls).orderBy(aiCalls.createdAt);

/** A proposal's sealed plan, from a fresh command. */
async function propose(d: VoiceDeps) {
  const r = await runVoiceCommand(d, HOST, AUDIO, NOW);
  if (!r.ok || !r.proposal) throw new Error(`no proposal: ${JSON.stringify(r)}`);
  return r.proposal.token;
}

describe("runVoiceCommand", () => {
  it("hears the command, proposes ONE move, reads it back from the database, and changes nothing yet", async () => {
    const d = deps();
    const r = await runVoiceCommand(d, HOST, AUDIO, NOW);
    expect(r).toMatchObject({
      ok: true,
      transcript: "Move my Thursday call with Ada to Friday at 9",
      speech:
        "Move Intro call with Ada from Thursday, November 26 at 2 PM to Friday, November 27 at 9 AM? Ada will get an email with the new time.",
      proposal: { kind: "move", heading: "Move this meeting?", confirmLabel: "Confirm move" },
    });
    expect((await row(adaId)).startsAt).toEqual(ADA);
    expect(d.onChanged).not.toHaveBeenCalled();

    // Whisper got the spellings it might need: the host, the guests, the meeting types.
    const whisper = d.transcriber as ReturnType<typeof mockTranscriber>;
    expect(whisper.calls[0]?.providerOptions?.groq?.prompt).toBe(
      "Words that may come up: Sakif Azwad, Ada, Intro call.",
    );
    // Two cost rows: Whisper (audio seconds) and the planner (tokens). No text in either.
    expect(await calls()).toEqual([
      expect.objectContaining({
        feature: TRANSCRIPTION_FEATURE,
        model: "whisper-large-v3-turbo",
        hostId: "host",
        outcome: "ok",
        audioSeconds: 4,
        inputTokens: null,
      }),
      expect.objectContaining({
        feature: VOICE_FEATURE,
        model: "mock-model",
        outcome: "ok",
        // One model call (the mock reports 200/40 per call): the proposal ended the loop.
        inputTokens: 200,
        outputTokens: 40,
        audioSeconds: null,
      }),
    ]);
  });

  it("answers a question without a proposal: the model's words are what's said", async () => {
    const d = deps({
      model: mockModelSteps([{ text: "You have one meeting, with Ada on Thursday at 2 PM." }]),
    });
    expect(await runVoiceCommand(d, HOST, AUDIO, NOW)).toEqual({
      ok: true,
      transcript: "Move my Thursday call with Ada to Friday at 9",
      speech: "You have one meeting, with Ada on Thursday at 2 PM.",
      proposal: null,
    });
  });

  it("says no cheaply first: wrong type or too big is refused before the budget or Whisper", async () => {
    const d = deps();
    expect(await runVoiceCommand(d, HOST, { ...AUDIO, mediaType: "video/mp4" }, NOW)).toEqual({
      ok: false,
      error: "bad_audio",
    });
    expect(await runVoiceCommand(d, HOST, { ...AUDIO, bytes: new Uint8Array(0) }, NOW)).toEqual({
      ok: false,
      error: "bad_audio",
    });
    expect(
      await runVoiceCommand(d, HOST, { ...AUDIO, bytes: new Uint8Array(MAX_AUDIO_BYTES + 1) }, NOW),
    ).toEqual({ ok: false, error: "too_long" });
    expect(d.limit).not.toHaveBeenCalled();
    expect((d.transcriber as ReturnType<typeof mockTranscriber>).calls).toHaveLength(0);
  });

  it("over budget: nothing is sent to Whisper or the model", async () => {
    const d = deps({ limit: vi.fn(async () => ({ ok: false, retryAfterSeconds: 120 }) as const) });
    expect(await runVoiceCommand(d, HOST, AUDIO, NOW)).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSeconds: 120,
    });
    expect((d.transcriber as ReturnType<typeof mockTranscriber>).calls).toHaveLength(0);
    expect(await calls()).toHaveLength(0);
  });

  it("silence: logged (Whisper billed it) but the planner is never called", async () => {
    const model = mockModelSteps(moveScript());
    const d = deps({
      transcriber: mockTranscriber({ segments: [{ text: " Thank you.", noSpeech: 0.95 }] }, 1),
      model,
    });
    expect(await runVoiceCommand(d, HOST, AUDIO, NOW)).toEqual({ ok: false, error: "no_speech" });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await calls()).toEqual([
      expect.objectContaining({ feature: TRANSCRIPTION_FEATURE, audioSeconds: 1 }),
    ]);
  });

  it("a clip longer than the browser allows isn't planned", async () => {
    const model = mockModelSteps(moveScript());
    const d = deps({ transcriber: mockTranscriber("Move Ada and then a long story", 40), model });
    expect(await runVoiceCommand(d, HOST, AUDIO, NOW)).toEqual({ ok: false, error: "too_long" });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("a failure is reported (scrubbed by the wiring) and logged, and the host hears 'try again'", async () => {
    const d = deps({ transcriber: mockTranscriber(new Error("Groq 503")) });
    expect(await runVoiceCommand(d, HOST, AUDIO, NOW)).toEqual({ ok: false, error: "failed" });
    expect(d.report).toHaveBeenCalledOnce();
    expect(await calls()).toEqual([expect.objectContaining({ outcome: "error", audioSeconds: null })]);

    const planner = deps({ model: mockModelSteps([new Error("model down")]) });
    expect(await runVoiceCommand(planner, HOST, AUDIO, NOW)).toMatchObject({
      ok: false,
      error: "failed",
      transcript: "Move my Thursday call with Ada to Friday at 9",
    });
  });

  it("is off without a key", async () => {
    expect(await runVoiceCommand(deps({ transcriber: null }), HOST, AUDIO, NOW)).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});

describe("confirmVoicePlan", () => {
  it("moves the meeting by hand (no assistant recorded), runs the job once, and a second click is harmless", async () => {
    const d = deps();
    const token = await propose(d);
    const done = {
      ok: true,
      speech: "Done. Intro call with Ada is now Friday, November 27 at 9 AM. Ada gets an email.",
    };
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toEqual(done);
    expect(await row(adaId)).toMatchObject({
      startsAt: FRIDAY_9AM,
      rescheduledBy: "host",
      changedByClient: null,
      changedByHostId: "host",
    });
    expect(d.onChanged).toHaveBeenCalledExactlyOnceWith({
      bookingId: adaId,
      change: "rescheduled",
      sequence: 1,
      previousStartsAt: ADA,
    });
    // Google was read LIVE at confirm time, like the Move button.
    expect(d.calendar.busyTimes).toHaveBeenCalled();

    expect(await confirmVoicePlan(d, HOST, token, NOW)).toEqual(done);
    expect(d.onChanged).toHaveBeenCalledOnce();
  });

  it("cancels with the reason, by hand, once", async () => {
    const d = deps({
      model: mockModelSteps([{ tool: "proposeCancel", input: { bookingId: adaId, reason: "I'm ill" } }]),
    });
    const token = await propose(d);
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toEqual({
      ok: true,
      speech: "Done. Intro call with Ada is cancelled. Ada gets an email.",
    });
    expect(await row(adaId)).toMatchObject({
      status: "cancelled",
      cancelledBy: "host",
      cancellationReason: "I'm ill",
      changedByClient: null,
    });
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toMatchObject({ ok: true });
    expect(d.onChanged).toHaveBeenCalledExactlyOnceWith({
      bookingId: adaId,
      change: "cancelled",
      sequence: 1,
    });
  });

  it("only opens for its own host, unchanged, within five minutes", async () => {
    const d = deps();
    const token = await propose(d);
    await db
      .insert(user)
      .values({ id: "other", name: "Grace", email: "grace@example.com", username: "grace" });
    const grace = { id: "other", name: "Grace", timeZone: "Asia/Dhaka" };
    expect(await confirmVoicePlan(d, grace, token, NOW)).toMatchObject({ ok: false, error: "invalid" });
    const tampered = token.slice(0, -4) + (token.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(await confirmVoicePlan(d, HOST, tampered, NOW)).toMatchObject({ ok: false, error: "invalid" });
    const later = new Date(NOW.getTime() + PLAN_TTL_MS + 1);
    expect(await confirmVoicePlan(d, HOST, token, later)).toMatchObject({ ok: false, error: "expired" });
    expect((await row(adaId)).startsAt).toEqual(ADA);
    expect(d.onChanged).not.toHaveBeenCalled();
  });

  it("re-checks at confirm time: a time taken since the proposal moves nothing", async () => {
    const d = deps();
    const token = await propose(d);
    await book(db, FRIDAY_9AM, NOW, { guestEmail: "grace@example.com" });
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toMatchObject({
      ok: false,
      error: "slot_unavailable",
    });
    expect((await row(adaId)).startsAt).toEqual(ADA);
  });

  it("fails closed when Google can't be read at confirm time", async () => {
    const d = deps({
      calendar: {
        busyTimes: vi.fn(async () => {
          throw new CalendarUnavailableError("unavailable", "Google down");
        }),
      },
    });
    const token = await propose(d);
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toMatchObject({
      ok: false,
      error: "calendar_unavailable",
    });
    expect((await row(adaId)).startsAt).toEqual(ADA);
  });

  it("a meeting cancelled since the proposal can't be moved", async () => {
    const d = deps();
    const token = await propose(d);
    await db
      .update(bookings)
      .set({ status: "cancelled", cancelledBy: "guest", cancelledAt: NOW })
      .where(eq(bookings.id, adaId));
    expect(await confirmVoicePlan(d, HOST, token, NOW)).toMatchObject({ ok: false, error: "not_changeable" });
  });
});
