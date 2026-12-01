import { and, eq } from "drizzle-orm";
import { Inngest } from "inngest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookingBriefs,
  bookingReminders,
  bookings,
  pushDevices,
  webhookDeliveries,
  webhookEndpoints,
} from "@/db/schema";
import type { Database } from "@/db/types";
import { MOBILE_CLIENT } from "@/lib/api";
import { APP, book, connectCalendar, SECRET, setupHost } from "@/test/booking-fixture";
import { createTestDb } from "@/test/db";
import { CalendarUnavailableError } from "../calendar/google-api";
import type { BriefOutcome } from "../ai/briefs";
import type { SyncAttempt } from "../calendar/sync";
import {
  createMemorySender,
  PermanentEmailError,
  resendError,
  type EmailMessage,
  type EmailSender,
} from "../email/sender";
import { cancelBookingAsHost, rescheduleBookingByToken } from "../manage-booking";
import { devicesOf, registerDevice, removeDeviceByFid } from "../push/devices";
import type { PushMessage, SendResult } from "../push/fcm";
import { reminderEventId } from "../reminders";
import {
  attemptDelivery,
  deleteOldDeliveries,
  queueBookingDeliveries,
  sealSecret,
} from "../webhooks/deliveries";
import { newWebhookSecret } from "../webhooks/signing";
import type { postWebhook } from "../webhooks/transport";
import {
  BOOKING_CHANGED,
  CALENDAR_SYNC,
  REMINDER_DUE,
  WEBHOOK_DELIVER,
  type BookingChangedData,
  type JobEvent,
} from "./events";
import { createJobFunctions } from "./functions";
import {
  onBookingChanged,
  onCalendarConnected,
  onCalendarSync,
  onReminderDue,
  onReminderSweep,
  RetryLaterError,
  sendBookingPushes,
  type JobDeps,
  type Steps,
} from "./handlers";
import { runInline } from "./inline";

/*
 * Day 17 background jobs, on a real (in-memory) Postgres with a fake Google
 * and an in-memory mailbox. Two ways to run a handler:
 *  - durable(): behaves like Inngest. Each finished step's result is saved
 *    (as JSON, as Inngest stores it) and returned instead of re-running the
 *    step when the function runs again after a failure.
 *  - runInline(): the fallback, exactly as production uses it.
 */

const LONG_AGO = new Date("2026-11-01T00:00:00Z");
const NOW = new Date("2026-11-19T00:00:00Z");
const START = new Date("2026-11-20T04:00:00Z");

let db: Database;

beforeEach(async () => {
  db = await createTestDb();
  await setupHost(db);
}, 30_000);

function makeDeps(
  opts: {
    attempt?: (id: string) => Promise<SyncAttempt>;
    sender?: EmailSender;
    /** Day 26: the webhook receiver's answer (default: 200). */
    post?: typeof postWebhook;
  } = {},
) {
  const sender = opts.sender ?? createMemorySender();
  const report = vi.fn();
  const attemptSync = vi.fn(opts.attempt ?? (async () => ({ outcome: "synced" }) as SyncAttempt));
  const prepareBrief = vi.fn<(bookingId: string) => Promise<BriefOutcome>>(async () => "no_content");
  const deps: JobDeps = {
    db,
    sender,
    appUrl: APP,
    secret: SECRET,
    calendar: { attemptSync },
    report,
    now: () => NOW,
    briefs: { prepare: prepareBrief },
    webhooks: {
      queue: (change) => queueBookingDeliveries(db, change, NOW),
      attempt: (id, options) =>
        attemptDelivery(
          {
            db,
            secret: SECRET,
            now: () => NOW,
            allowPrivate: false,
            post: opts.post ?? (async () => ({ status: 200, body: "", ms: 5 })),
          },
          id,
          options,
        ),
      cleanup: () => deleteOldDeliveries(db, NOW),
    },
  };
  return { deps, sender, report, attemptSync, prepareBrief };
}

function durable() {
  const memo = new Map<string, unknown>();
  const sent: JobEvent[] = [];
  const sleeps: Date[] = [];
  const steps: Steps = {
    async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
      if (memo.has(id)) return memo.get(id) as T;
      const value = await fn();
      memo.set(id, JSON.parse(JSON.stringify(value ?? null)));
      return memo.get(id) as T;
    },
    async sleepUntil(_id, until) {
      sleeps.push(until);
    },
    async sendEvent(id, events) {
      if (memo.has(id)) return;
      memo.set(id, true);
      sent.push(...events);
    },
  };
  return { steps, memo, sent, sleeps };
}

const changed = (
  bookingId: string,
  sequence = 0,
  extra: Partial<BookingChangedData> = {},
): BookingChangedData => ({
  bookingId,
  change: "created",
  sequence,
  at: LONG_AGO.toISOString(),
  ...extra,
});

const recipients = (sent: EmailMessage[]) => sent.map((m) => m.to).sort();

describe("booking-changed", () => {
  it("writes Google first, then emails both sides; the guest's has their manage link", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sender, attemptSync } = makeDeps();
    const run = durable();

    const result = await onBookingChanged(changed(r.booking.id), run.steps, deps);

    // No webhook endpoints: nothing queued (Day 26).
    expect(result).toEqual({
      calendar: "synced",
      brief: "no_content",
      guest: "sent",
      host: "sent",
      webhooks: 0,
      push: "off", // no FCM key in these deps (Day 36)
    });
    expect(attemptSync).toHaveBeenCalledWith(r.booking.id);
    const mail = sender as ReturnType<typeof createMemorySender>;
    expect(recipients(mail.sent)).toEqual(["ada@example.com", "sakif@example.com"]);
    const guest = mail.sent.find((m) => m.to === "ada@example.com")!;
    expect(guest.html).toContain(`${APP}/booking/${r.manageToken}`);
    expect(mail.keys.sort()).toEqual([`booking/${r.booking.id}/0/guest`, `booking/${r.booking.id}/0/host`]);
    // What Inngest would store: status words, no names or emails.
    expect(JSON.stringify([...run.memo.values()])).not.toMatch(/Ada|@|Private/);
  });

  it("writes the AI brief before the host's email, which carries it; the guest's never does (Day 18)", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sender, prepareBrief } = makeDeps();
    prepareBrief.mockImplementation(async (id: string) => {
      await db.insert(bookingBriefs).values({
        bookingId: id,
        summary: "Ada wants to talk about hiring.",
        agenda: ["Hiring needs", "Availability"],
        prepare: ["Your rates"],
        model: "mock-model",
      });
      return "written" as const;
    });

    const result = await onBookingChanged(changed(r.booking.id), durable().steps, deps);

    expect(result.brief).toBe("written");
    const mail = sender as ReturnType<typeof createMemorySender>;
    const host = mail.sent.find((m) => m.to === "sakif@example.com")!;
    const guest = mail.sent.find((m) => m.to === "ada@example.com")!;
    expect(host.text).toContain("Ada wants to talk about hiring.");
    expect(host.text).toContain("Written by AI from Ada's answers");
    expect(host.text).toMatch(/1\. Hiring needs[\s\S]*2\. Availability[\s\S]*- Your rates/);
    expect(guest.text).not.toContain("hiring");
  });

  it("only a new booking gets a brief; moves and cancellations don't call the AI", async () => {
    const r = await book(db, START, LONG_AGO);
    await rescheduleBookingByToken(db, r.manageToken, new Date("2026-11-20T05:00:00Z"), LONG_AGO);
    const { deps, prepareBrief } = makeDeps();
    const result = await onBookingChanged(
      changed(r.booking.id, 1, { change: "rescheduled", previousStartsAt: START.toISOString() }),
      durable().steps,
      deps,
    );
    expect(result.brief).toBe("not_needed");
    expect(prepareBrief).not.toHaveBeenCalled();
  });

  it("the guest's email doesn't wait for the AI", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sender, prepareBrief } = makeDeps();
    let finishBrief = () => {};
    prepareBrief.mockImplementation(
      () => new Promise<"written">((resolve) => (finishBrief = () => resolve("written"))),
    );
    const mail = sender as ReturnType<typeof createMemorySender>;

    const run = onBookingChanged(changed(r.booking.id), durable().steps, deps);
    await vi.waitFor(() => expect(mail.sent.map((m) => m.to)).toEqual(["ada@example.com"]));
    finishBrief(); // the model answers
    await run;
    expect(recipients(mail.sent)).toEqual(["ada@example.com", "sakif@example.com"]);
  });

  it("a retry repeats only the step that failed: the guest isn't emailed twice", async () => {
    const r = await book(db, START, LONG_AGO);
    const inbox: EmailMessage[] = [];
    let hostFails = true;
    const sender: EmailSender = {
      async send(m) {
        if (m.to === "sakif@example.com" && hostFails) throw new Error("mail provider down");
        inbox.push(m); // no idempotency here: this test proves the step memo on its own
      },
    };
    const { deps } = makeDeps({ sender });
    const run = durable();

    await expect(onBookingChanged(changed(r.booking.id), run.steps, deps)).rejects.toThrow(
      "mail provider down",
    );
    hostFails = false;
    await onBookingChanged(changed(r.booking.id), run.steps, deps); // Inngest's retry

    expect(recipients(inbox)).toEqual(["ada@example.com", "sakif@example.com"]);
  });

  it("a guest email that keeps failing doesn't hold back the host's", async () => {
    const r = await book(db, START, LONG_AGO);
    const inbox: EmailMessage[] = [];
    const sender: EmailSender = {
      async send(m) {
        if (m.to === "ada@example.com") throw new Error("address bounces");
        inbox.push(m);
      },
    };
    const { deps } = makeDeps({ sender });
    const run = durable();
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(onBookingChanged(changed(r.booking.id), run.steps, deps)).rejects.toThrow(
        "address bounces",
      );
    }
    expect(recipients(inbox)).toEqual(["sakif@example.com"]); // sent once, on the first attempt
  });

  it("skips the emails of a change that's been overtaken by a newer one", async () => {
    const r = await book(db, START, LONG_AGO);
    await rescheduleBookingByToken(db, r.manageToken, new Date("2026-11-20T05:00:00Z"), LONG_AGO);
    const { deps, sender } = makeDeps();

    const result = await onBookingChanged(changed(r.booking.id, 0), durable().steps, deps);

    expect(result).toMatchObject({ guest: "superseded", host: "superseded" });
    expect((sender as ReturnType<typeof createMemorySender>).sent).toHaveLength(0);
  });

  it("emails only the guest when the host cancelled, and the guest's moved-meeting email keeps its link", async () => {
    const r = await book(db, START, LONG_AGO);
    const moved = await rescheduleBookingByToken(
      db,
      r.manageToken,
      new Date("2026-11-20T05:00:00Z"),
      LONG_AGO,
    );
    if (!moved.ok) throw new Error("setup");
    const { deps, sender } = makeDeps();
    const mail = sender as ReturnType<typeof createMemorySender>;

    await onBookingChanged(
      changed(r.booking.id, 1, { change: "rescheduled", previousStartsAt: START.toISOString() }),
      durable().steps,
      deps,
    );
    expect(mail.sent.find((m) => m.to === "ada@example.com")!.html).toContain(`/booking/${r.manageToken}`);

    const cancelled = await cancelBookingAsHost(db, "host", r.booking.id, null, LONG_AGO);
    if (!cancelled.ok) throw new Error("setup");
    const result = await onBookingChanged(
      changed(r.booking.id, cancelled.sequence, { change: "cancelled" }),
      durable().steps,
      deps,
    );
    expect(result).toMatchObject({ guest: "sent", host: "not_needed" });
  });

  it("hands a temporary Google failure to the retrying job, without waiting or reporting", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sender, report } = makeDeps({
      attempt: async () => ({ outcome: "failed", error: new Error("503"), retryable: true }),
    });
    const run = durable();

    const result = await onBookingChanged(changed(r.booking.id), run.steps, deps);

    expect(result.calendar).toBe("retry");
    expect(run.sent).toEqual([{ name: CALENDAR_SYNC, data: { bookingId: r.booking.id } }]);
    expect(report).not.toHaveBeenCalled(); // the retrying job reports the final failure
    expect((sender as ReturnType<typeof createMemorySender>).sent).toHaveLength(2);
  });

  it("reports lost access once and doesn't retry it (only reconnecting fixes it)", async () => {
    const r = await book(db, START, LONG_AGO);
    const error = new CalendarUnavailableError("access_lost", "revoked");
    const { deps, report } = makeDeps({
      attempt: async () => ({ outcome: "failed", error, retryable: false }),
    });
    const run = durable();

    expect((await onBookingChanged(changed(r.booking.id), run.steps, deps)).calendar).toBe("failed");
    expect(run.sent).toEqual([]);
    expect(report).toHaveBeenCalledExactlyOnceWith(error, { area: "calendar-sync", bookingId: r.booking.id });
  });
});

describe("calendar-sync", () => {
  it("throws on a temporary failure so Inngest tries again", async () => {
    const { deps, report } = makeDeps({
      attempt: async () => ({ outcome: "failed", error: new Error("timeout"), retryable: true }),
    });
    await expect(onCalendarSync({ bookingId: "b" }, durable().steps, deps)).rejects.toBeInstanceOf(
      RetryLaterError,
    );
    expect(report).not.toHaveBeenCalled();
  });

  it("gives up quietly on lost access after reporting it", async () => {
    const error = new CalendarUnavailableError("access_lost", "revoked");
    const { deps, report } = makeDeps({
      attempt: async () => ({ outcome: "failed", error, retryable: false }),
    });
    expect(await onCalendarSync({ bookingId: "b" }, durable().steps, deps)).toBe("failed");
    expect(report).toHaveBeenCalledOnce();
  });
});

describe("calendar-backfill", () => {
  it("queues one sync per upcoming booking that isn't in Google yet", async () => {
    await connectCalendar(db);
    const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
    const notYet = await book(db, at(48), LONG_AGO);
    const failed = await book(db, at(72), LONG_AGO);
    const synced = await book(db, at(96), LONG_AGO);
    const cancelled = await book(db, at(120), LONG_AGO);
    await db.update(bookings).set({ calendarSync: "failed" }).where(eq(bookings.id, failed.booking.id));
    await db
      .update(bookings)
      .set({ calendarSync: "synced", calendarEventId: "x" })
      .where(eq(bookings.id, synced.booking.id));
    await cancelBookingAsHost(db, "host", cancelled.booking.id, null, LONG_AGO);
    const { deps } = makeDeps();
    const run = durable();

    expect(await onCalendarConnected({ userId: "host" }, run.steps, deps)).toEqual({ bookings: 2 });
    expect(run.sent).toEqual([
      { name: CALENDAR_SYNC, data: { bookingId: notYet.booking.id } },
      { name: CALENDAR_SYNC, data: { bookingId: failed.booking.id } },
    ]);
  });
});

describe("reminders", () => {
  it("the sweep queues each due reminder under its own event id", async () => {
    // Booked long ago, starting 90 minutes from now: its hour-before reminder is due in 30.
    const start = new Date(NOW.getTime() + 90 * 60_000);
    const r = await book(db, start, LONG_AGO);
    const { deps } = makeDeps();
    const run = durable();

    await onReminderSweep(run.steps, deps);

    const data = { bookingId: r.booking.id, kind: "hour", startsAt: start.toISOString() };
    expect(run.sent).toEqual([
      {
        name: REMINDER_DUE,
        id: reminderEventId(data as never),
        data: { ...data, remindAt: expect.any(String) },
      },
    ]);
  });

  it("a reminder job sleeps until its minute, then sends", async () => {
    const start = new Date(NOW.getTime() + 3 * 3_600_000);
    const r = await book(db, start, LONG_AGO);
    const { deps, sender } = makeDeps();
    const run = durable();
    const remindAt = new Date(start.getTime() - 3_600_000);

    const outcome = await onReminderDue(
      {
        bookingId: r.booking.id,
        kind: "hour",
        startsAt: start.toISOString(),
        remindAt: remindAt.toISOString(),
      },
      run.steps,
      deps,
    );

    expect(run.sleeps).toEqual([remindAt]);
    expect(outcome).toBe("sent");
    expect((sender as ReturnType<typeof createMemorySender>).sent).toHaveLength(1);
  });
});

describe("inline fallback", () => {
  const event = (bookingId: string): JobEvent => ({ name: BOOKING_CHANGED, data: changed(bookingId) });

  it("runs the same job right away: Google, then both emails", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sender, attemptSync } = makeDeps();
    await runInline(event(r.booking.id), deps);
    expect(attemptSync).toHaveBeenCalledOnce();
    expect(recipients((sender as ReturnType<typeof createMemorySender>).sent)).toEqual([
      "ada@example.com",
      "sakif@example.com",
    ]);
  });

  it("reports a failed email and still sends the other one", async () => {
    const r = await book(db, START, LONG_AGO);
    const inbox: EmailMessage[] = [];
    const sender: EmailSender = {
      async send(m) {
        if (m.to === "ada@example.com") throw new Error("bounced");
        inbox.push(m);
      },
    };
    const { deps, report } = makeDeps({ sender });
    await runInline(event(r.booking.id), deps);
    expect(recipients(inbox)).toEqual(["sakif@example.com"]);
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      area: "booking-emails",
      bookingId: r.booking.id,
    });
  });

  it("gives a temporary Google failure one immediate second try, and reports it once", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, report, attemptSync } = makeDeps({
      attempt: async () => ({ outcome: "failed", error: new Error("503"), retryable: true }),
    });
    await runInline(event(r.booking.id), deps);
    expect(attemptSync).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(RetryLaterError), {
      area: "calendar-sync",
      bookingId: r.booking.id,
    });
  });
});

describe("Inngest functions", () => {
  it("registers seven functions; the two that touch Google share one queue per booking", () => {
    const { deps } = makeDeps();
    const fns = createJobFunctions(new Inngest({ id: "test", isDev: true }), deps);
    const byId = Object.fromEntries(fns.map((f) => [f.opts.id, f.opts]));
    expect(Object.keys(byId).sort()).toEqual([
      "booking-changed",
      "calendar-backfill",
      "calendar-sync",
      "reminder-send",
      "reminder-sweep",
      "webhook-cleanup",
      "webhook-deliver",
    ]);
    expect(byId["booking-changed"]!.concurrency).toEqual(byId["calendar-sync"]!.concurrency);
    expect(byId["webhook-deliver"]!.retries).toBe(8);
    expect(byId["webhook-cleanup"]!.triggers).toEqual([{ cron: "23 3 * * *" }]);
    expect(byId["booking-changed"]!.concurrency).toMatchObject({ limit: 1, scope: "env" });
    expect(byId["reminder-sweep"]!.triggers).toEqual([{ cron: "*/15 * * * *" }]);
  });
});

describe("webhooks in the jobs (Day 26)", () => {
  async function subscribe() {
    const [e] = await db
      .insert(webhookEndpoints)
      .values({
        userId: "host",
        url: "https://hooks.example.com/x",
        events: ["booking.created"],
        secretEncrypted: "pending",
      })
      .returning({ id: webhookEndpoints.id });
    await db
      .update(webhookEndpoints)
      .set({ secretEncrypted: sealSecret(newWebhookSecret(), e!.id, SECRET) })
      .where(eq(webhookEndpoints.id, e!.id));
  }

  it("booking-changed queues one delivery job per endpoint; Inngest sees ids, never the guest", async () => {
    await subscribe();
    const r = await book(db, START, LONG_AGO);
    const { deps } = makeDeps();
    const run = durable();
    const result = await onBookingChanged(changed(r.booking.id), run.steps, deps);
    expect(result.webhooks).toBe(1);
    const deliver = run.sent.filter((e) => e.name === WEBHOOK_DELIVER);
    expect(deliver).toHaveLength(1);
    expect(deliver[0]!.data).toEqual({ deliveryId: expect.stringMatching(/^msg_/) });
    // What Inngest stores (step results and events): no names, no addresses.
    expect(JSON.stringify([...run.memo.values(), ...run.sent])).not.toMatch(/Ada|@example/);
    // A retry of the whole run queues nothing new.
    await onBookingChanged(changed(r.booking.id), durable().steps, deps);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(1);
  });

  it("inline (no Inngest): one try, and a failure is recorded as failed for the host's Retry", async () => {
    await subscribe();
    const r = await book(db, START, LONG_AGO);
    const { deps, report } = makeDeps({ post: async () => ({ status: 503, body: "", ms: 1 }) });
    await runInline({ name: BOOKING_CHANGED, data: changed(r.booking.id) }, deps);
    const [d] = await db.select().from(webhookDeliveries);
    expect(d).toMatchObject({ status: "failed", attempts: 1, lastStatusCode: 503 });
    expect(report).not.toHaveBeenCalled(); // a receiver's 503 isn't our error
  });
});

/**
 * A mailbox that refuses one address, the way Resend's test sender refuses anyone but the account's
 * owner (Day 29 story): a permanent error by default, or the given one.
 */
function refusing(
  address: string,
  error: Error = resendError(
    "validation_error",
    "You can only send testing emails to your own email address",
  ),
) {
  const inner = createMemorySender();
  const send = inner.send.bind(inner);
  return Object.assign(inner, {
    async send(m: EmailMessage, o?: Parameters<EmailSender["send"]>[1]) {
      if (m.to === address) throw error;
      return send(m, o);
    },
  });
}

describe("refused emails (Day 29 story)", () => {
  it("Resend errors: refusals are permanent, outages and rate limits are worth retrying", () => {
    expect(resendError("validation_error", "x")).toBeInstanceOf(PermanentEmailError);
    expect(resendError("invalid_api_key", "x")).toBeInstanceOf(PermanentEmailError);
    for (const name of ["rate_limit_exceeded", "internal_server_error", "application_error", undefined]) {
      const error = resendError(name, "x");
      expect(error, String(name)).not.toBeInstanceOf(PermanentEmailError);
    }
  });

  it("a refused guest address is reported once, not retried, and the host still gets theirs", async () => {
    const r = await book(db, START, LONG_AGO);
    const sender = refusing("ada@example.com");
    const { deps, report } = makeDeps({ sender });
    const result = await onBookingChanged(changed(r.booking.id), durable().steps, deps);
    expect(result).toMatchObject({ guest: "rejected", host: "sent" });
    expect(sender.sent.map((m) => m.to)).toEqual(["sakif@example.com"]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(expect.any(PermanentEmailError), {
      area: "booking-emails",
      bookingId: r.booking.id,
    });
  });

  it("a failure that can pass still throws, so Inngest retries the step", async () => {
    const r = await book(db, START, LONG_AGO);
    const sender = refusing("ada@example.com", resendError("internal_server_error", "down"));
    const { deps } = makeDeps({ sender });
    await expect(onBookingChanged(changed(r.booking.id), durable().steps, deps)).rejects.toThrow("down");
  });

  it("a refused reminder is recorded (no sweep tries again) and reported", async () => {
    const start = new Date(NOW.getTime() + 2 * 3_600_000);
    const r = await book(db, start, LONG_AGO);
    const { deps, report } = makeDeps({ sender: refusing("ada@example.com") });
    const due = {
      bookingId: r.booking.id,
      kind: "hour" as const,
      startsAt: start.toISOString(),
      remindAt: new Date(start.getTime() - 3_600_000).toISOString(),
    };
    expect(await onReminderDue(due, durable().steps, deps)).toBe("rejected");
    expect(report).toHaveBeenCalledWith(expect.any(PermanentEmailError), {
      area: "reminders",
      bookingId: r.booking.id,
    });
    const recorded = await db
      .select()
      .from(bookingReminders)
      .where(and(eq(bookingReminders.bookingId, r.booking.id), eq(bookingReminders.kind, "hour")));
    expect(recorded).toHaveLength(1);
    expect(await onReminderDue(due, durable().steps, deps)).toBe("already_sent");
  });
});

describe("push notifications (Day 36)", () => {
  const PHONE = "6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f";
  const TABLET = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

  /** The real device table; FCM faked. `answer` decides each send's result. */
  async function withPhones(answer: (m: PushMessage) => SendResult = () => ({ ok: true })) {
    await registerDevice(
      db,
      { userId: "host", clientId: MOBILE_CLIENT.id, installId: PHONE, fid: "phone" },
      NOW,
    );
    const sent: PushMessage[] = [];
    const made = makeDeps();
    made.deps.push = {
      devicesOf: (ids) => devicesOf(db, ids),
      send: vi.fn(async (m: PushMessage) => {
        sent.push(m);
        return answer(m);
      }),
      forget: (fid) => removeDeviceByFid(db, fid),
    };
    return { ...made, sent };
  }

  it("a guest's booking reaches the host's phone, on the host's clock; Inngest stores counts only", async () => {
    const r = await book(db, START, LONG_AGO); // 10:00 in Dhaka
    const { deps, sent } = await withPhones();
    const run = durable();

    const result = await onBookingChanged(changed(r.booking.id), run.steps, deps);

    expect(result.push).toEqual({ sent: 1, forgotten: 0, rejected: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      fid: "phone",
      title: "New booking: Intro call",
      data: { bookingId: r.booking.id, change: "created" },
      tag: `booking-${r.booking.id}-0`,
    });
    expect(sent[0]!.body).toMatch(/^Ada, Fri 20 Nov, 10:00\sAM$/);
    expect(JSON.stringify(run.memo.get("push"))).not.toMatch(/Ada|phone|@/);
  });

  it("never the guest's notes, answers or reason: those stay behind the app's sign-in", async () => {
    const r = await book(db, START, LONG_AGO);
    await db.update(bookings).set({ guestNotes: "Private: my salary" }).where(eq(bookings.id, r.booking.id));
    const { deps, sent } = await withPhones();
    await onBookingChanged(changed(r.booking.id), durable().steps, deps);
    expect(JSON.stringify(sent)).not.toContain("Private");
  });

  it("cancelling on your own phone doesn't buzz it (the email rule: hostIsTold)", async () => {
    const r = await book(db, START, LONG_AGO);
    const cancelled = await cancelBookingAsHost(db, "host", r.booking.id, "Ill", LONG_AGO);
    if (!cancelled.ok) throw new Error("cancel failed");
    const { deps, sent } = await withPhones();

    const outcome = await sendBookingPushes(
      deps,
      changed(r.booking.id, cancelled.sequence, { change: "cancelled" }),
    );

    expect(outcome).toEqual({ sent: 0, forgotten: 0, rejected: 0 });
    expect(sent).toEqual([]);
  });

  it("a change that's been overtaken sends nothing; no FCM key sends nothing", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sent } = await withPhones();
    expect(await sendBookingPushes(deps, changed(r.booking.id, 5))).toBe("superseded");
    expect(sent).toEqual([]);
    expect(await sendBookingPushes(makeDeps().deps, changed(r.booking.id))).toBe("off");
  });

  it("an uninstalled app's FID is forgotten; the host's other phone still gets it", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, sent } = await withPhones((m) =>
      m.fid === "phone"
        ? { ok: false, kind: "unregistered", status: 404, reason: "UNREGISTERED" }
        : { ok: true },
    );
    await registerDevice(
      db,
      { userId: "host", clientId: MOBILE_CLIENT.id, installId: TABLET, fid: "tablet" },
      NOW,
    );

    expect(await sendBookingPushes(deps, changed(r.booking.id))).toEqual({
      sent: 1,
      forgotten: 1,
      rejected: 0,
    });
    expect(sent.map((m) => m.fid).sort()).toEqual(["phone", "tablet"]);
    expect((await db.select().from(pushDevices)).map((d) => d.fid)).toEqual(["tablet"]);
  });

  it("FCM busy: the step throws for Inngest to retry, and the retry doesn't email anyone twice", async () => {
    const r = await book(db, START, LONG_AGO);
    let busy = true;
    const { deps, sent, sender } = await withPhones(() =>
      busy ? { ok: false, kind: "retry", status: 503, reason: "HTTP 503" } : { ok: true },
    );
    const run = durable();

    await expect(onBookingChanged(changed(r.booking.id), run.steps, deps)).rejects.toThrow(RetryLaterError);
    busy = false;
    const result = await onBookingChanged(changed(r.booking.id), run.steps, deps);

    expect(result.push).toEqual({ sent: 1, forgotten: 0, rejected: 0 });
    expect(sent).toHaveLength(2); // the same tag both times: the phone shows one
    expect(new Set(sent.map((m) => m.tag)).size).toBe(1);
    expect((sender as ReturnType<typeof createMemorySender>).sent).toHaveLength(2); // guest + host, once each
  });

  it("a refused message is reported once (FCM's code, nothing else) and not retried", async () => {
    const r = await book(db, START, LONG_AGO);
    const { deps, report } = await withPhones(() => ({
      ok: false,
      kind: "rejected",
      status: 400,
      reason: "INVALID_ARGUMENT",
    }));
    expect(await sendBookingPushes(deps, changed(r.booking.id))).toEqual({
      sent: 0,
      forgotten: 0,
      rejected: 1,
    });
    expect(report).toHaveBeenCalledOnce();
    expect(String(report.mock.calls[0]![0])).toBe("Error: FCM refused a notification: INVALID_ARGUMENT");
  });
});
