"use client";

import { Mic } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { SILENT_RMS } from "@/components/voice/level";
import { canSpeak, loadVoices, speak, stopSpeaking } from "@/components/voice/speak";
import { useCanRecord, useRecorder, type Clip } from "@/components/voice/use-recorder";
import { tooManyAttempts } from "@/lib/rate-limit-text";
import { cn } from "@/lib/utils";
import { confirmVoicePlanAction, voiceCommandAction } from "./voice-actions";

type CommandResult = Awaited<ReturnType<typeof voiceCommandAction>>;
type Proposal = NonNullable<Extract<CommandResult, { ok: true }>["proposal"]>;

type View =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "answer"; transcript: string; speech: string }
  | { kind: "proposal"; transcript: string; proposal: Proposal; confirming: boolean }
  | { kind: "done"; speech: string }
  | { kind: "error"; message: string; transcript?: string };

/** Matches the server's limit (MAX_AUDIO_SECONDS): the browser stops by itself at 15 s. */
const MAX_MS = 15_000;
/** Shorter than this is a tap, not a hold: recording carries on until the next press. */
const TAP_MS = 350;
/** A clip this short holds no command (a click of the button). */
const MIN_CLIP_MS = 500;

const ERRORS: Record<string, string> = {
  unavailable: "Voice isn't available right now.",
  bad_audio: "That recording couldn't be used. Try again.",
  too_long: "That was too long. Say one short sentence, 15 seconds at most.",
  no_speech: "I didn't hear anything. Hold the button while you speak.",
  failed: "Something went wrong with that. Try again.",
};

const SPEAK_KEY = "voice-speak";

/** "Read replies aloud": on unless switched off, remembered per browser (light, per-viewer: Day 26's rule). */
const readAloud = {
  get: () => {
    try {
      return localStorage.getItem(SPEAK_KEY) !== "off";
    } catch {
      return true;
    }
  },
  set: (on: boolean) => {
    try {
      localStorage.setItem(SPEAK_KEY, on ? "on" : "off");
    } catch {
      // Storage blocked: the choice lasts for this page only.
    }
    listeners.forEach((l) => l());
  },
};
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/**
 * The host's voice assistant (Day 40). Hold the mic (or tap it, or press Space
 * or Enter on it), say what to change, let go. What was heard is shown; the
 * answer is shown and read aloud; a change is a card with Confirm. Nothing
 * changes until Confirm, and Confirm is only ever a click on this page.
 */
export function VoiceCard() {
  const canRecord = useCanRecord();
  // False on the server and in the first render, so it matches the HTML; the switch appears after.
  const speaks = useSyncExternalStore(subscribe, canSpeak, () => false);
  const voiceOn = useSyncExternalStore(subscribe, readAloud.get, () => true);
  const [view, setView] = useState<View>({ kind: "idle" });
  /** Tapped rather than held: recording runs until the next press (or 15 s). */
  const [toggled, setToggled] = useState(false);
  const [now, setNow] = useState(0);
  const pressedAt = useRef(0);
  // Each request has a number; an answer for an older one (Dismiss, a new recording) is dropped.
  const requests = useRef(0);
  const hintId = useId();
  const statusId = useId();

  const say = (text: string) => {
    if (voiceOn) speak(text);
  };

  useEffect(loadVoices, []);
  // Leaving the dashboard stops the voice mid-sentence.
  useEffect(() => stopSpeaking, []);

  const send = async ({ blob, ms, peak }: Clip) => {
    setToggled(false);
    if (ms < MIN_CLIP_MS) {
      setView({ kind: "error", message: "Hold the button while you speak, then let go." });
      return;
    }
    // Nobody spoke: nothing is uploaded (no Whisper call, nothing for it to invent).
    if (peak < SILENT_RMS) {
      setView({ kind: "error", message: ERRORS.no_speech! });
      return;
    }
    const request = ++requests.current;
    setView({ kind: "sending" });
    const form = new FormData();
    const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
    form.append("audio", new File([blob], `command.${ext}`, { type: blob.type }));
    let result: CommandResult | null = null;
    try {
      result = await voiceCommandAction(form);
    } catch {
      // Offline, or a deploy in between.
    }
    if (request !== requests.current) return;
    if (!result) {
      setView({ kind: "error", message: ERRORS.failed! });
    } else if (result.ok) {
      setView(
        result.proposal
          ? { kind: "proposal", transcript: result.transcript, proposal: result.proposal, confirming: false }
          : { kind: "answer", transcript: result.transcript, speech: result.speech },
      );
      say(result.speech);
    } else {
      const message =
        result.error === "rate_limited" ? tooManyAttempts(result.retryAfterSeconds) : ERRORS[result.error]!;
      setView({
        kind: "error",
        message,
        ...("transcript" in result ? { transcript: result.transcript } : {}),
      });
    }
  };

  const recorder = useRecorder({
    maxMs: MAX_MS,
    onClip: (clip) => void send(clip),
    onBlocked: () => {
      setToggled(false);
      setView({
        kind: "error",
        message:
          "MeetReady can't use your microphone. Allow it for this site in your browser's settings, then try again.",
      });
    },
  });
  const listening = recorder.state !== "idle";

  // The seconds left, while listening.
  useEffect(() => {
    if (recorder.state !== "recording") return;
    const tick = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(tick);
  }, [recorder.state]);
  const secondsLeft =
    recorder.state === "recording"
      ? Math.max(0, Math.ceil((MAX_MS - (now - recorder.startedAt.current)) / 1000))
      : null;

  const begin = (asToggle: boolean) => {
    stopSpeaking(); // talking over the reply interrupts it
    requests.current++; // and any answer still on its way is stale
    setView({ kind: "idle" });
    setToggled(asToggle);
    void recorder.start();
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no focus ring flash, no text selection on a long press
    if (listening) {
      recorder.stop(); // a second press ends a tapped recording
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId); // sliding off the button doesn't end it early
    pressedAt.current = performance.now();
    begin(false);
  };
  const onPointerUp = () => {
    if (!listening || toggled || pressedAt.current === 0) return;
    const held = performance.now() - pressedAt.current;
    pressedAt.current = 0;
    if (held < TAP_MS)
      setToggled(true); // a tap: keep listening until the next press
    else recorder.stop();
  };
  // Keyboard and screen readers click without a pointer (detail 0): toggle.
  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return;
    if (listening) recorder.stop();
    else begin(true);
  };

  const confirm = async (proposal: Proposal, transcript: string) => {
    const request = ++requests.current;
    setView({ kind: "proposal", transcript, proposal, confirming: true });
    let result: Awaited<ReturnType<typeof confirmVoicePlanAction>> | null = null;
    try {
      result = await confirmVoicePlanAction(proposal.token);
    } catch {
      // Offline: nothing is known to have changed.
    }
    if (request !== requests.current) return;
    if (!result) {
      setView({ kind: "error", message: "That didn't go through. Check your connection and try again." });
      return;
    }
    setView(result.ok ? { kind: "done", speech: result.speech } : { kind: "error", message: result.speech });
    say(result.speech);
  };

  const dismiss = () => {
    requests.current++;
    stopSpeaking();
    setView({ kind: "idle" });
  };

  const status = listening
    ? recorder.state === "starting"
      ? "Opening the microphone…"
      : toggled
        ? `Listening. Press again when you're done (${secondsLeft} s left).`
        : `Listening… let go when you're done (${secondsLeft} s left).`
    : view.kind === "sending"
      ? "Working it out…"
      : null;

  return (
    <section aria-labelledby="voice-heading">
      <Card className="gap-4">
        <div className="flex items-start gap-4">
          <button
            type="button"
            disabled={!canRecord || view.kind === "sending" || (view.kind === "proposal" && view.confirming)}
            aria-pressed={listening}
            aria-describedby={hintId}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onClick={onClick}
            onKeyDown={(e) => {
              if (e.key === "Escape" && listening) {
                e.preventDefault();
                recorder.cancel();
                setToggled(false);
              }
            }}
            onContextMenu={(e) => e.preventDefault()}
            className={cn(
              "bg-primary text-primary-foreground focus-visible:ring-ring/50 relative flex size-14 shrink-0 touch-none items-center justify-center rounded-full transition-transform outline-none select-none focus-visible:ring-[3px] active:scale-95 disabled:opacity-50",
              listening && "ring-primary/30 scale-105 ring-8",
            )}
          >
            <Mic aria-hidden className="size-6" />
            <span className="sr-only">{listening ? "Stop listening" : "Talk to MeetReady"}</span>
          </button>
          <div className="min-w-0 flex-1">
            <h2 id="voice-heading" className="text-xl font-semibold">
              Voice assistant
            </h2>
            <p id={hintId} className="text-muted-foreground text-sm">
              {canRecord !== false ? (
                <>
                  Hold the button and say what to change, like &ldquo;Move my 3 PM with Ada to Friday
                  morning&rdquo;. Nothing changes until you confirm.
                </>
              ) : (
                "This browser can't record audio. Try a recent Chrome, Edge, Firefox or Safari."
              )}
            </p>
          </div>
        </div>

        <div aria-live="polite" id={statusId} className="flex flex-col gap-3 empty:hidden">
          {status && <p className="text-sm font-medium">{status}</p>}
          {!listening && view.kind !== "idle" && view.kind !== "sending" && (
            <Reply view={view} onConfirm={confirm} onDismiss={dismiss} />
          )}
        </div>

        <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-3 text-xs">
          <p>
            Your recording goes to an AI model (Groq) to be turned into text. MeetReady keeps neither.{" "}
            <Link
              href="/privacy#voice-assistant"
              className="hover:text-foreground underline underline-offset-4"
            >
              Privacy
            </Link>
          </p>
          {speaks && (
            <label className="flex items-center gap-2">
              <Switch
                checked={voiceOn}
                onCheckedChange={(on) => {
                  if (!on) stopSpeaking();
                  readAloud.set(on);
                }}
              />
              Read replies aloud
            </label>
          )}
        </div>
      </Card>
    </section>
  );
}

function Reply({
  view,
  onConfirm,
  onDismiss,
}: {
  view: Exclude<View, { kind: "idle" | "sending" }>;
  onConfirm: (proposal: Proposal, transcript: string) => void;
  onDismiss: () => void;
}) {
  const heard = "transcript" in view && view.transcript && (
    // What Whisper heard, so a misheard name is caught before anything is confirmed.
    <p className="text-muted-foreground text-sm">
      You said: <q className="text-foreground">{view.transcript}</q>
    </p>
  );
  switch (view.kind) {
    case "answer":
      return (
        <div className="flex flex-col gap-1 border-t pt-3">
          {heard}
          {/* Plain text, never HTML: the model's words (cleaned on the server). */}
          <p className="text-sm">{view.speech}</p>
          <p className="text-muted-foreground text-xs">Reply written by AI.</p>
        </div>
      );
    case "proposal": {
      const { proposal } = view;
      return (
        <div className="flex flex-col gap-3 border-t pt-3">
          {heard}
          <div className="bg-primary/[0.03] rounded-lg border p-4">
            <h3 className="font-semibold">{proposal.heading}</h3>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
              {proposal.rows.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-muted-foreground mt-2 text-xs">
              Checked just now. The guest gets an email from MeetReady once you confirm.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button disabled={view.confirming} onClick={() => onConfirm(proposal, view.transcript)}>
                {view.confirming ? "Working…" : proposal.confirmLabel}
              </Button>
              <Button variant="outline" disabled={view.confirming} onClick={onDismiss}>
                Not now
              </Button>
            </div>
          </div>
        </div>
      );
    }
    case "done":
      return <p className="border-t pt-3 text-sm font-medium">{view.speech}</p>;
    case "error":
      return (
        <div className="flex flex-col gap-1 border-t pt-3">
          {heard}
          <p className="text-destructive text-sm">{view.message}</p>
        </div>
      );
  }
}
