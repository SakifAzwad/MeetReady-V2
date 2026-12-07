/*
 * Speech out (Day 40): the browser's own text-to-speech (the Web Speech API),
 * behind three functions, so a hosted voice (Groq's Orpheus, say) could replace
 * it in one file.
 *
 * Why the browser's: free, no quota, nothing added to the wait. A hosted voice
 * on Groq's free plan allows 100 requests a day, and adds a round trip and an
 * audio download to every reply.
 *
 * Privacy: some browser voices run on a server. Chrome's "Google …" voices send
 * the text to Google, and the text names guests. So only a LOCAL voice
 * (`localService`) is used; with none, nothing is spoken and the words are on
 * screen anyway. Every OS ships one (Windows, macOS, Android, iOS).
 *
 * Browser-only (a plain module, no "use client": it's called from client code).
 */

export function canSpeak(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

/** A local English voice: the device's default one if it's English, else the first. Null if none (yet). */
export function localEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const local = voices.filter((v) => v.localService && /^en(-|_|$)/i.test(v.lang));
  return local.find((v) => v.default) ?? local.find((v) => /^en[-_]US$/i.test(v.lang)) ?? local[0] ?? null;
}

/**
 * Chrome fills the voice list after the page loads (`voiceschanged`): call this early (on mount) so the
 * first reply has a voice to use. Returns a cleanup.
 */
export function loadVoices(): () => void {
  if (!canSpeak()) return () => {};
  const read = () => void window.speechSynthesis.getVoices();
  read();
  window.speechSynthesis.addEventListener("voiceschanged", read);
  return () => window.speechSynthesis.removeEventListener("voiceschanged", read);
}

/** Reads `text` aloud, interrupting anything already speaking. Does nothing without a local English voice. */
export function speak(text: string): void {
  if (!canSpeak()) return;
  const voice = localEnglishVoice(window.speechSynthesis.getVoices());
  if (!voice) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 1.05;
  window.speechSynthesis.speak(utterance);
}

/** Stops speaking: when the host presses the mic again (talking over the reply), or leaves. */
export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}
