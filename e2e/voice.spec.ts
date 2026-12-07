import type { Browser, Page } from "@playwright/test";
import { emailsTo, expect, fakeGroq, randomIp, signInAs, test, waitForEmails, type Host } from "./fixtures";
import { BASE_URL } from "./support/config";
import { book, guestEmail } from "./support/booking";

/*
 * Day 40: the host's voice assistant on the dashboard, in a real browser with
 * a real microphone stream (Chrome's fake device: a beep), the real
 * MediaRecorder, the real server action and planner tools, and a fake Groq
 * that scripts what Whisper "hears" and what the model calls. The booking,
 * the move, the emails and the database are all real.
 *
 * The fake finds each test's script by a marker in the guest's name: the app
 * sends upcoming guests' names to Whisper as spelling hints, and the model
 * sees them in listBookings.
 */

test.use({
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

/** A signed-in host page with the microphone allowed, and the browser's speech replaced by a recorder. */
async function voicePage(browser: Browser, host: Host, consoleErrors: string[]): Promise<Page> {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { "x-forwarded-for": randomIp() },
    permissions: ["microphone"],
  });
  await signInAs(context, host);
  await context.addInitScript(() => {
    const spoken: string[] = [];
    Object.assign(window, { __spoken: spoken });
    // A local English voice, and speak() writes down what it would say instead of saying it.
    window.SpeechSynthesisUtterance = class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    } as unknown as typeof SpeechSynthesisUtterance;
    const voice = { name: "Test", lang: "en-US", localService: true, default: true, voiceURI: "test" };
    window.speechSynthesis.getVoices = () => [voice as SpeechSynthesisVoice];
    window.speechSynthesis.speak = (u) => void spoken.push(u.text);
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  return page;
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);

/** Holds the mic button for a moment while Chrome's fake microphone beeps into it, then lets go. */
async function holdAndSpeak(page: Page) {
  const mic = page.getByRole("button", { name: "Talk to MeetReady" });
  // Disabled until the page has hydrated and knows the browser can record.
  await expect(mic).toBeEnabled();
  await mic.hover();
  await page.mouse.down();
  await expect(page.getByText(/^Listening… let go when you're done/)).toBeVisible();
  await page.waitForTimeout(1_200);
  await page.mouse.up();
}

/** "2026-12-18" and "10:30" on the host's clock (Dhaka), as the model would say them. */
function dhaka(iso: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

test("the host says a move, sees and hears it, confirms, and the meeting moves by hand", async ({
  host,
  browser,
  newGuest,
  db,
  consoleErrors,
}) => {
  const marker = fakeGroq.marker();
  const guest = `Ada ${marker}`;
  const email = guestEmail("Ada");
  await book(await newGuest(), host, guest, email);
  await waitForEmails(email, 1);
  const [b] = (await db.query("select id, starts_at from bookings where host_id = $1", [host.id])).rows;

  const page = await voicePage(browser, host, consoleErrors);
  // A free time to move to, from the booking page's own free times (its own time doesn't count as busy).
  const slots = (await (
    await page.request.get(
      `/api/slots?${new URLSearchParams({
        username: host.username,
        slug: "intro",
        from: new Date(b.starts_at.getTime() - 86_400_000).toISOString(),
        to: new Date(b.starts_at.getTime() + 3 * 86_400_000).toISOString(),
        move: b.id,
      })}`,
    )
  ).json()) as { slots: { start: string }[] };
  const target = slots.slots.find(
    (s) => new Date(s.start).getTime() > b.starts_at.getTime() + 3_600_000,
  )!.start;
  const { date, time } = dhaka(target);

  await fakeGroq.script(marker, {
    transcript: `Move my meeting with ${guest} to ${time}.`,
    // One call: code picks the earliest free start in the range (here, exactly that time), and the proposal
    // ends the loop, so the model is never asked for a sentence.
    calls: [{ name: "proposeMove", arguments: { bookingId: b.id, date, earliest: time, latest: time } }],
    reply: "Never asked for.",
  });

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Voice assistant" })).toBeVisible();
  await holdAndSpeak(page);

  await expect(page.getByRole("heading", { name: "Move this meeting?" })).toBeVisible();
  await expect(page.getByText(`Move my meeting with ${guest} to ${time}.`)).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: `Intro call with ${guest}` })).toBeVisible();
  // Read back from the proposal (our code's words): the model wrote nothing.
  await expect
    .poll(() => spoken(page))
    .toEqual([expect.stringMatching(/^Move Intro call with Ada .* to .*\? Ada will get an email/)]);
  // Proposing changed nothing.
  const [still] = (await db.query("select starts_at from bookings where id = $1", [b.id])).rows;
  expect(still.starts_at).toEqual(b.starts_at);

  await page.getByRole("button", { name: "Confirm move" }).click();
  await expect(page.getByText(/^Done\. Intro call with Ada .* is now/)).toBeVisible();
  const [moved] = (
    await db.query("select starts_at, rescheduled_by, changed_by_client from bookings where id = $1", [b.id])
  ).rows;
  expect(moved).toMatchObject({
    starts_at: new Date(target),
    rescheduled_by: "host",
    changed_by_client: null,
  });

  // Like the Move button: the guest is told the host moved it; no "through Claude" receipt for the host.
  expect((await waitForEmails(email, 2)).at(-1)!.html).toContain("Sakif moved your meeting");
  expect(emailsTo(host.email)).toHaveLength(1);

  // The cost log: Whisper's audio seconds (2.4 → 3), and the planner's tokens. No text stored.
  const logged = (
    await db.query(
      "select feature, audio_seconds, input_tokens from ai_calls where host_id = $1 order by created_at",
      [host.id],
    )
  ).rows;
  expect(logged).toEqual([
    { feature: "voice_transcription", audio_seconds: 3, input_tokens: null },
    { feature: "voice_command", audio_seconds: null, input_tokens: expect.any(Number) },
  ]);
  await page.context().close();
});

test("from the keyboard: Enter starts and stops; Not now changes nothing", async ({
  host,
  browser,
  newGuest,
  db,
  consoleErrors,
}) => {
  const marker = fakeGroq.marker();
  const guest = `Grace ${marker}`;
  const email = guestEmail("Grace");
  await book(await newGuest(), host, guest, email);
  await waitForEmails(email, 1);
  const [b] = (await db.query("select id from bookings where host_id = $1", [host.id])).rows;
  await fakeGroq.script(marker, {
    transcript: `Cancel my call with ${guest}.`,
    calls: [{ name: "proposeCancel", arguments: { bookingId: b.id, reason: null } }],
    reply: "Ready.",
  });

  const page = await voicePage(browser, host, consoleErrors);
  await page.goto("/dashboard");
  const mic = page.getByRole("button", { name: "Talk to MeetReady" });
  await expect(mic).toBeEnabled();
  await mic.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Listening\. Press again when you're done/)).toBeVisible();
  await page.waitForTimeout(1_000);
  await page.getByRole("button", { name: "Stop listening" }).press("Enter");

  await expect(page.getByRole("heading", { name: "Cancel this meeting?" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Cancel this meeting?" })).toBeHidden();

  const [row] = (await db.query("select status from bookings where id = $1", [b.id])).rows;
  expect(row.status).toBe("confirmed");
  expect(emailsTo(email)).toHaveLength(1);
  await page.context().close();
});

test("silence: says nothing was heard, and the model is never asked", async ({
  host,
  browser,
  newGuest,
  consoleErrors,
}) => {
  const marker = fakeGroq.marker();
  await book(await newGuest(), host, `Ada ${marker}`, guestEmail("Ada"));
  await fakeGroq.script(marker, { transcript: "", silence: true, reply: "Should never be asked." });

  const page = await voicePage(browser, host, consoleErrors);
  await page.goto("/dashboard");
  await holdAndSpeak(page);
  await expect(page.getByText("I didn't hear anything. Hold the button while you speak.")).toBeVisible();
  // One request carried the marker: Whisper's. None went to the model.
  expect(await fakeGroq.calls(marker)).toBe(1);
  await page.context().close();
});
