import type { TranscriptionModel } from "ai";
import { z } from "zod";

/*
 * Speech to text (Day 40): one short recording in, its words out. Written for
 * any voice feature (the host's assistant today, the guest's on Day 41), so it
 * knows nothing about bookings.
 *
 * Why the provider's model is called directly (`doGenerate`), one layer under
 * the AI SDK's `transcribe()`: we need Whisper's per-segment `no_speech_prob`,
 * which only the raw response carries. Silence or a breath is the common
 * failure of push-to-talk, and Whisper answers silence with an invented
 * "Thank you." rather than nothing. A planner that hears "Thank you." might
 * still do something, so silent segments are dropped here, before any model
 * reads the text.
 *
 * Settings, and why:
 *  - English only (`language: "en"`): a few seconds of accented English can be
 *    detected as another language. A fixed language is also more accurate.
 *  - temperature 0: the most likely words, the same every time.
 *  - `prompt`: words that may come up (the host's guests, meeting types).
 *    Whisper reads it as earlier text and copies spellings from it: "Ada", not
 *    "Ayda"; "Sakif", not "Sakeef".
 */

/** The AI SDK's current transcription model interface (MockTranscriptionModelV4 in tests). */
export type Transcriber = Extract<TranscriptionModel, { specificationVersion: "v4" }>;

/** Over this, Whisper itself thinks a segment holds no speech. 0.6 is the usual cut-off. */
export const NO_SPEECH_THRESHOLD = 0.6;
/** What Whisper writes for a silent or noise-only clip, when that's ALL it wrote. */
export const SILENCE_WORDS =
  /^(?:you|thank you|thanks|thank you for watching|thanks for watching|bye|okay|ok)[.!?…\s]*$/i;
/** A spoken command is a sentence. Longer clips are refused before they're sent (and billed). */
export const MAX_AUDIO_SECONDS = 15;
export const TRANSCRIBE_TIMEOUT_MS = 10_000;
/** Whisper reads at most 224 tokens of prompt; a few hundred characters of names fit well inside. */
export const MAX_PROMPT_LENGTH = 600;

/** The audio formats browsers record (MediaRecorder): webm/ogg Opus, and mp4 (AAC) on Safari. */
export const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"] as const;

/** "audio/webm;codecs=opus" → "audio/webm", if it's one we accept. */
export function audioType(mediaType: string): (typeof AUDIO_TYPES)[number] | null {
  const base = mediaType.split(";")[0]!.trim().toLowerCase();
  return (AUDIO_TYPES as readonly string[]).includes(base) ? (base as (typeof AUDIO_TYPES)[number]) : null;
}

/** "Words that may come up: Ada Lovelace, Intro call." Deduplicated, cut to fit Whisper's prompt. */
export function whisperPrompt(words: string[]): string | undefined {
  const unique = [...new Set(words.map((w) => w.replace(/\s+/g, " ").trim()).filter(Boolean))];
  if (unique.length === 0) return undefined;
  let prompt = "Words that may come up:";
  for (const w of unique) {
    const next = `${prompt} ${w},`;
    if (next.length > MAX_PROMPT_LENGTH) break;
    prompt = next;
  }
  return prompt.endsWith(",") ? `${prompt.slice(0, -1)}.` : undefined;
}

/** The part of Groq's verbose_json answer we read. Anything else in it is ignored. */
const verboseBody = z.object({
  segments: z
    .array(z.object({ text: z.string(), no_speech_prob: z.number() }))
    .nullish()
    .transform((s) => s ?? null),
});

export type Transcription =
  | { ok: true; text: string; seconds: number }
  /** Nothing said (silence, a breath, background noise): billed, but there's nothing to act on. */
  | { ok: false; reason: "no_speech"; seconds: number }
  | { ok: false; reason: "failed"; error: unknown };

/** One recording to text. Never throws. */
export async function transcribe(
  model: Transcriber,
  audio: Uint8Array,
  mediaType: string,
  promptWords: string[] = [],
): Promise<Transcription> {
  try {
    const result = await model.doGenerate({
      audio,
      mediaType,
      providerOptions: {
        groq: {
          language: "en",
          temperature: 0,
          responseFormat: "verbose_json",
          ...(whisperPrompt(promptWords) ? { prompt: whisperPrompt(promptWords)! } : {}),
        },
      },
      abortSignal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
    });
    const seconds = Math.ceil(result.durationInSeconds ?? 0);
    const body = verboseBody.safeParse(result.response.body);
    const segments = body.success ? body.data.segments : null;
    // With segments, keep only the ones Whisper thinks are speech; without (another provider), the text.
    const text = (
      segments
        ? segments
            .filter((s) => s.no_speech_prob < NO_SPEECH_THRESHOLD)
            .map((s) => s.text)
            .join(" ")
        : result.text
    )
      .replace(/\s+/g, " ")
      .trim();
    // Punctuation alone ("...", "?") is also nothing said, and so is a whole clip of nothing but Whisper's
    // favourite inventions for silence ("you", "Thank you."): the eval on real silence got " you" with a LOW
    // no_speech_prob (Day 40 story 7). No command consists of only those words.
    if (!/[\p{L}\p{N}]/u.test(text) || SILENCE_WORDS.test(text))
      return { ok: false, reason: "no_speech", seconds };
    return { ok: true, text, seconds };
  } catch (error) {
    return { ok: false, reason: "failed", error };
  }
}
