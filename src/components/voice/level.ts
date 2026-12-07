/*
 * How loud a recording got (Day 40), measured in the browser while recording, so a press where nobody spoke is
 * never uploaded: no Whisper call, no quota, and no chance for Whisper to invent words for silence (story 7).
 */

/**
 * Root mean square of one frame of samples (-1 to 1): the usual measure of loudness. A quiet room through a
 * browser's noise suppression is around 0.001–0.005; speech at a laptop is around 0.03–0.3.
 */
export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

/** Below this the whole clip was silence. Low on purpose: a quiet voice must still get through. */
export const SILENT_RMS = 0.01;
