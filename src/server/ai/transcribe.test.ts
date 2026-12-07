import { describe, expect, it } from "vitest";
import { mockTranscriber } from "@/test/mock-model";
import { audioType, MAX_PROMPT_LENGTH, transcribe, whisperPrompt } from "./transcribe";

const AUDIO = new Uint8Array([1, 2, 3]);

describe("transcribe (Day 40)", () => {
  it("returns the words and the seconds, and asks for English, temperature 0 and per-segment detail", async () => {
    const model = mockTranscriber("Move my 3 PM with Ada to Friday morning.", 4);
    const r = await transcribe(model, AUDIO, "audio/webm", ["Ada Lovelace", "Intro call"]);
    expect(r).toEqual({ ok: true, text: "Move my 3 PM with Ada to Friday morning.", seconds: 4 });
    expect(model.calls[0]).toMatchObject({
      mediaType: "audio/webm",
      providerOptions: {
        groq: {
          language: "en",
          temperature: 0,
          responseFormat: "verbose_json",
          prompt: "Words that may come up: Ada Lovelace, Intro call.",
        },
      },
    });
  });

  it("drops what Whisper itself thinks is silence: its invented 'Thank you.' never reaches the planner", async () => {
    const silent = mockTranscriber({ segments: [{ text: " Thank you.", noSpeech: 0.93 }] }, 2);
    expect(await transcribe(silent, AUDIO, "audio/webm")).toEqual({
      ok: false,
      reason: "no_speech",
      seconds: 2,
    });

    const mixed = mockTranscriber({
      segments: [
        { text: " Cancel my call with Grace.", noSpeech: 0.02 },
        { text: " Thank you.", noSpeech: 0.88 },
      ],
    });
    expect(await transcribe(mixed, AUDIO, "audio/webm")).toMatchObject({
      ok: true,
      text: "Cancel my call with Grace.",
    });
  });

  it.each([" you", " Thank you.", "Thanks for watching!", "Bye."])(
    "a clip of nothing but '%s' is nothing said, even when Whisper is sure it's speech",
    async (words) => {
      expect(await transcribe(mockTranscriber(words), AUDIO, "audio/webm")).toMatchObject({
        ok: false,
        reason: "no_speech",
      });
    },
  );

  it("keeps those words inside a real command", async () => {
    expect(await transcribe(mockTranscriber("Cancel Ada, thank you."), AUDIO, "audio/webm")).toMatchObject({
      ok: true,
      text: "Cancel Ada, thank you.",
    });
  });

  it("treats punctuation alone as nothing said", async () => {
    expect(await transcribe(mockTranscriber(" ..."), AUDIO, "audio/ogg")).toMatchObject({
      ok: false,
      reason: "no_speech",
    });
  });

  it("never throws: a provider failure comes back as a result", async () => {
    const r = await transcribe(mockTranscriber(new Error("503")), AUDIO, "audio/webm");
    expect(r).toMatchObject({ ok: false, reason: "failed" });
  });
});

describe("whisperPrompt", () => {
  it("lists each word once and fits Whisper's prompt", () => {
    expect(whisperPrompt(["Ada", "Intro call", "Ada", "  "])).toBe(
      "Words that may come up: Ada, Intro call.",
    );
    expect(whisperPrompt([])).toBeUndefined();
    const long = whisperPrompt(Array.from({ length: 200 }, (_, i) => `Guest Number ${i}`))!;
    expect(long.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH);
    expect(long).toMatch(/Guest Number \d+\.$/);
  });
});

describe("audioType", () => {
  it.each([
    ["audio/webm;codecs=opus", "audio/webm"],
    ["audio/mp4", "audio/mp4"],
    ["AUDIO/OGG; codecs=opus", "audio/ogg"],
    ["video/webm", null],
    ["", null],
  ])("%s → %s", (type, expected) => {
    expect(audioType(type)).toBe(expected);
  });
});
