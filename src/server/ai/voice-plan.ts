import { z } from "zod";
import { seal, unseal } from "../seal";
import type { Proposal } from "./voice";

/*
 * The proposal, sealed for the round trip to the host's browser (Day 40).
 *
 * The server keeps nothing between "here's the plan" and "Confirm": the plan
 * travels to the browser and back, encrypted and authenticated with the same
 * helper as the manage tokens and webhook secrets (AES-256-GCM, its own key
 * label). So:
 *  - it can't be changed: an edited booking id or time fails to open;
 *  - it only opens for the host it was made for (their user id is the
 *    additional authenticated data): another account replaying it gets null;
 *  - it expires after five minutes: a forgotten tab can't confirm tomorrow;
 *  - the model never sees it, and no tool accepts it. Only a click in our own
 *    page sends it back. That's what makes it consent from a person, and why
 *    this isn't the "prepare, then confirm with a token" pair of TOOLS that was
 *    decided against on Day 22 (there, the model could call both).
 *
 * Confirming twice is harmless: the confirm step treats "already there" and
 * "already cancelled" as done. Expiry is the only replay limit it needs.
 */

const LABEL = "meetready/voice-plan/v1";
export const PLAN_TTL_MS = 5 * 60_000;

const sealedPlan = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), bookingId: z.uuid(), start: z.iso.datetime(), exp: z.number() }),
  z.object({
    kind: z.literal("cancel"),
    bookingId: z.uuid(),
    reason: z.string().max(500).nullable(),
    exp: z.number(),
  }),
]);

export function sealPlan(plan: Proposal, userId: string, secret: string, now: Date): string {
  const exp = now.getTime() + PLAN_TTL_MS;
  const body =
    plan.kind === "move"
      ? { kind: plan.kind, bookingId: plan.bookingId, start: plan.start.toISOString(), exp }
      : { kind: plan.kind, bookingId: plan.bookingId, reason: plan.reason, exp };
  return seal(JSON.stringify(body), userId, secret, LABEL);
}

export type OpenedPlan = { ok: true; plan: Proposal } | { ok: false; error: "invalid" | "expired" };

export function openPlan(token: string, userId: string, secret: string, now: Date): OpenedPlan {
  const text = unseal(token, userId, secret, LABEL);
  if (text === null) return { ok: false, error: "invalid" };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid" };
  }
  const parsed = sealedPlan.safeParse(json);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const p = parsed.data;
  if (now.getTime() > p.exp) return { ok: false, error: "expired" };
  return {
    ok: true,
    plan:
      p.kind === "move"
        ? { kind: "move", bookingId: p.bookingId, start: new Date(p.start) }
        : { kind: "cancel", bookingId: p.bookingId, reason: p.reason },
  };
}
