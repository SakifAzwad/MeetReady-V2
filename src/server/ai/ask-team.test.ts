import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiCalls, user } from "@/db/schema";
import type { Database } from "@/db/types";
import { EVENT_TYPE_DEFAULTS, eventTypeSchema } from "@/lib/validation/event-type";
import { assistantRequestSchema } from "@/lib/validation/booking";
import { createTestDb } from "@/test/db";
import { mockModelSteps, sentText } from "@/test/mock-model";
import { saveWeeklySchedule } from "../availability";
import { CalendarUnavailableError } from "../calendar/busy";
import { createTeamEventType } from "../team-event-types";
import { acceptInvite, createInvite, createTeam } from "../teams";
import { askAssistant, type AskDeps } from "./ask";

/*
 * Day 32: the booking assistant on a team's page. Ada works 9–5 in Dhaka
 * (03:00–11:00 UTC), Grace 9–5 in London (09:00–17:00 UTC). On Monday 7 Dec:
 *  - collective "sync": only 09:00–11:00 UTC, when both work;
 *  - round-robin "demo": 03:00–17:00 UTC, when either does.
 * The model is scripted (one full-day search, in UTC); the slots are real.
 */

const NOW = new Date("2026-12-01T00:00:00Z");
const MONDAY = "2026-12-07";
const hour = (iso: string) => Number(iso.slice(11, 13));
const wholeDay = {
  tool: "findTimes",
  input: { from: MONDAY, to: MONDAY, earliest: null, latest: null, timeZone: "UTC" },
};

let db: Database;
let teamId: string;

const parse = (over: object) =>
  eventTypeSchema.parse({
    ...EVENT_TYPE_DEFAULTS,
    durationMinutes: 30,
    minimumNoticeMinutes: 0,
    bookingWindowDays: null,
    ...over,
  });

beforeEach(async () => {
  db = await createTestDb();
  for (const [id, timeZone] of [
    ["ada", "Asia/Dhaka"],
    ["grace", "Europe/London"],
  ] as const) {
    await db.insert(user).values({ id, name: id, email: `${id}@example.com`, username: id, timeZone });
    await saveWeeklySchedule(db, id, {
      timeZone,
      rules: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startTime: "09:00", endTime: "17:00" })),
    });
  }
  const team = await createTeam(db, "ada", { name: "Acme Sales", slug: "acme" });
  if (!team.ok) throw new Error("setup");
  teamId = team.id;
  const invite = await createInvite(db, "ada", teamId, NOW);
  if (!invite.ok || !(await acceptInvite(db, "grace", invite.token, NOW)).ok) throw new Error("setup");
  for (const [slug, kind] of [
    ["sync", "collective"],
    ["demo", "round_robin"],
  ] as const) {
    const r = await createTeamEventType(
      db,
      "ada",
      teamId,
      parse({ title: slug, slug }),
      ["ada", "grace"],
      kind,
    );
    if (!r.ok) throw new Error(r.error);
  }
}, 30_000);

function deps(down: string[] = []) {
  const limit = vi.fn(async () => ({ ok: true }) as const);
  const model = mockModelSteps([wholeDay, { text: "Here are some Monday times." }]);
  const d: AskDeps = {
    db,
    model,
    modelId: "mock-model",
    limit,
    busyTimes: vi.fn(async (hostId: string) => {
      if (down.includes(hostId)) throw new CalendarUnavailableError("unavailable", "down");
      return [];
    }),
    report: vi.fn(),
  };
  return { d, limit, model };
}

const ask = (d: AskDeps, slug: string) =>
  askAssistant(d, { team: "acme", slug, message: "Monday any time", timeZone: "UTC" }, NOW);

describe("the assistant on a team's page", () => {
  it("collective: suggests only times when every host works, and tells the model it's all of them", async () => {
    const { d, model } = deps();
    const r = await ask(d, "sync");
    if (!r.ok) throw new Error(r.error);
    expect(r.slots).toHaveLength(3);
    expect(r.slots.every((s) => hour(s.start) >= 9 && hour(s.start) < 11)).toBe(true);
    const sent = sentText(model);
    expect(sent).toContain("with Acme Sales, a team");
    expect(sent).toContain("all of the team's hosts together");
    // The team's name only: the hosts' names don't go to the model.
    expect(sent).not.toMatch(/\bada\b|\bgrace\b/i);
  });

  it("round-robin: times when ANY host works, beyond the overlap", async () => {
    const { d, model } = deps();
    const r = await ask(d, "demo");
    if (!r.ok) throw new Error(r.error);
    expect(r.slots.some((s) => hour(s.start) < 9 || hour(s.start) >= 11)).toBe(true);
    expect(sentText(model)).toContain("one of the team's hosts");
    expect(sentText(model)).toContain("You can't choose which host the guest meets");
  });

  it("collective, one calendar unreadable: nothing suggested (every host must be free)", async () => {
    const { d } = deps(["grace"]);
    const r = await ask(d, "sync");
    expect(r).toMatchObject({ ok: true, slots: [] });
  });

  it("round-robin, one calendar unreadable: that host sits out, the other's times still come", async () => {
    const { d } = deps(["grace"]);
    const r = await ask(d, "demo");
    if (!r.ok) throw new Error(r.error);
    expect(r.slots.length).toBeGreaterThan(0);
    expect(r.slots.every((s) => hour(s.start) < 11)).toBe(true); // Ada's hours only
  });

  it("spends the TEAM's budget, and logs the call under no host", async () => {
    const { d, limit } = deps();
    await ask(d, "sync");
    expect(limit).toHaveBeenCalledWith({ teamId });
    const [call] = await db.select().from(aiCalls);
    expect(call).toMatchObject({ feature: "booking_assistant", hostId: null, outcome: "ok" });
  });

  it("an unknown team or meeting: not found, and no model call", async () => {
    const { d, model } = deps();
    expect(
      await askAssistant(d, { team: "nope", slug: "sync", message: "Monday", timeZone: "UTC" }, NOW),
    ).toEqual({ ok: false, error: "not_found" });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("the request names exactly one page: a username or a team", () => {
    const base = { slug: "sync", message: "Monday", timeZone: "UTC" };
    expect(assistantRequestSchema.safeParse({ ...base, team: "acme" }).success).toBe(true);
    expect(assistantRequestSchema.safeParse({ ...base, username: "ada" }).success).toBe(true);
    expect(assistantRequestSchema.safeParse({ ...base, team: "acme", username: "ada" }).success).toBe(false);
    expect(assistantRequestSchema.safeParse(base).success).toBe(false);
  });
});
