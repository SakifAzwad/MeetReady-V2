"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireOnboardedUser } from "@/server/auth/session";
import {
  confirmVoicePlan,
  MAX_AUDIO_BYTES,
  runVoiceCommand,
  type ConfirmResult,
  type VoiceCommandResult,
} from "@/server/ai/voice-command";
import { voiceDeps } from "@/server/ai/voice-deps";

/*
 * Day 40: the voice card's two server actions. The signed-in host comes from
 * the session, never from the request (server actions are public endpoints).
 * Server actions also check the Origin header, so another site can't post
 * audio or a sealed plan with the host's cookies.
 */

/** One recording: `audio` in a FormData (a File, the way a browser sends a Blob). */
export async function voiceCommandAction(form: FormData): Promise<VoiceCommandResult> {
  const user = await requireOnboardedUser();
  const audio = form.get("audio");
  if (!(audio instanceof File)) return { ok: false, error: "bad_audio" };
  // Checked before reading it into memory.
  if (audio.size > MAX_AUDIO_BYTES) return { ok: false, error: "too_long" };
  return runVoiceCommand(
    voiceDeps,
    { id: user.id, name: user.name, timeZone: user.timeZone },
    { bytes: new Uint8Array(await audio.arrayBuffer()), mediaType: audio.type },
    new Date(),
  );
}

/** Confirm: the sealed plan the previous answer gave this browser. */
export async function confirmVoicePlanAction(token: unknown): Promise<ConfirmResult> {
  const user = await requireOnboardedUser();
  const parsed = z.string().min(1).max(2000).safeParse(token);
  if (!parsed.success)
    return { ok: false, error: "invalid", speech: "That plan can't be used. Say it again." };
  const result = await confirmVoicePlan(
    voiceDeps,
    { id: user.id, name: user.name, timeZone: user.timeZone },
    parsed.data,
    new Date(),
  );
  // The week view and "Coming up" on the same page show the change.
  if (result.ok) refresh();
  return result;
}
