"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { rms } from "./level";

/*
 * Recording one short clip from the microphone (Day 40), for any voice
 * feature (the host's assistant now, the guest's on Day 41).
 *
 * MediaRecorder, the browser's own encoder: Opus in webm (Chrome, Firefox,
 * Edge) or AAC in mp4 (Safari). Both go to Whisper as they are, no converting.
 * 32 kbps is plenty for speech: 15 seconds is about 60 KB.
 *
 * The microphone is opened for each clip and closed right after (every track
 * stopped), so the browser's "recording" indicator is only on while the host
 * is talking.
 *
 * Releasing the button before the permission prompt is answered: the press
 * that asked for permission records nothing (it's flagged and discarded), and
 * the next press works. Holding a button through a prompt isn't possible.
 */

/** In order of preference; the first the browser can record is used. */
const TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];

export type RecorderState = "idle" | "starting" | "recording";
/** `peak`: the loudest moment, as RMS (level.ts). Below SILENT_RMS, nobody spoke. */
export type Clip = { blob: Blob; ms: number; peak: number };

const supported = () =>
  typeof navigator !== "undefined" &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof MediaRecorder !== "undefined";

/**
 * Whether this browser can record. Null on the server and in the first render (unknown: the button waits,
 * disabled, without claiming the browser can't), then true or false.
 */
export const useCanRecord = (): boolean | null =>
  useSyncExternalStore(
    () => () => {},
    supported,
    () => null,
  );

export function useRecorder({
  maxMs,
  onClip,
  onBlocked,
}: {
  maxMs: number;
  /** A finished clip. Not called for a discarded one. */
  onClip: (clip: Clip) => void;
  /** The browser or the person said no to the microphone. */
  onBlocked: () => void;
}) {
  const [state, setStateNow] = useState<RecorderState>("idle");
  // The same, readable from callbacks made before a re-render (a release right after a press).
  const phase = useRef<RecorderState>("idle");
  const setState = (next: RecorderState) => {
    phase.current = next;
    setStateNow(next);
  };
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const startedAt = useRef(0);
  /** Set when stop() comes before the mic is open, or by cancel(): the clip is thrown away. */
  const discard = useRef(false);
  const stopWhenOpen = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const handlers = useRef({ onClip, onBlocked });
  useEffect(() => {
    handlers.current = { onClip, onBlocked };
  });

  const meter = useRef<{ context: AudioContext; timer: ReturnType<typeof setInterval> } | null>(null);
  const peak = useRef(0);

  const closeMic = () => {
    if (meter.current) {
      clearInterval(meter.current.timer);
      void meter.current.context.close().catch(() => {});
      meter.current = null;
    }
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };

  /** Samples the loudness every 50 ms while recording; keeps the loudest. Best effort: no meter, no check. */
  const startMeter = (media: MediaStream) => {
    peak.current = 0;
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(media).connect(analyser);
      const frame = new Float32Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(frame);
        peak.current = Math.max(peak.current, rms(frame));
      }, 50);
      meter.current = { context, timer };
    } catch {
      peak.current = 1; // can't measure: let the server decide
    }
  };

  const stop = useCallback(() => {
    clearTimeout(timer.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
    else if (phase.current === "starting") stopWhenOpen.current = true;
  }, []);

  const cancel = useCallback(() => {
    discard.current = true;
    stop();
  }, [stop]);

  const start = useCallback(async () => {
    if (phase.current !== "idle") return;
    discard.current = false;
    stopWhenOpen.current = false;
    setState("starting");
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      setState("idle");
      handlers.current.onBlocked();
      return;
    }
    stream.current = media;
    if (stopWhenOpen.current) {
      // Released while the permission prompt was open: nothing was said into it.
      closeMic();
      setState("idle");
      return;
    }
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(media, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      closeMic();
      recorder.current = null;
      setState("idle");
      if (discard.current) return;
      handlers.current.onClip({
        blob: new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }),
        ms: performance.now() - startedAt.current,
        peak: peak.current,
      });
    };
    recorder.current = rec;
    startMeter(media);
    startedAt.current = performance.now();
    rec.start();
    setState("recording");
    timer.current = setTimeout(() => rec.state === "recording" && rec.stop(), maxMs);
  }, [maxMs]);

  // Leaving the page mid-recording: close the mic, keep nothing.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      discard.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      closeMic();
    },
    [],
  );

  return { state, start, stop, cancel, startedAt };
}
