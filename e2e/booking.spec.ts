import {
  book,
  chooseTime,
  fillDetails,
  guestEmail,
  openAnotherDay,
  openDay,
  timeButtons,
  timeList,
} from "./support/booking";
import { expect, test, waitForEmails } from "./fixtures";

test("a guest books a time from the host's profile, and it's gone for the next guest", async ({
  host,
  newGuest,
  db,
}) => {
  const guest = await newGuest();
  await guest.goto(`/${host.username}`);
  await guest.getByRole("link", { name: /Intro call/ }).click();
  await expect(guest).toHaveURL(`/${host.username}/intro`);

  const time = await chooseTime(guest, host);
  const day = (await guest
    .getByRole("button", { pressed: true, name: /times? available$/ })
    .getAttribute("aria-label"))!
    .split(", ")
    .slice(0, 2)
    .join(", ");

  // The browser's checks first: nothing typed yet.
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByText("Enter your name")).toBeVisible();

  await fillDetails(guest, "Ada Lovelace", guestEmail("Ada"));
  await guest.getByLabel(/Anything to share/).fill("Looking forward to it.");
  await guest.getByRole("button", { name: "Confirm booking" }).click();

  const confirmation = guest.getByRole("status");
  await expect(guest.getByRole("heading", { name: "You're booked with Sakif" })).toBeVisible();
  await expect(confirmation).toContainText(time);
  await expect(confirmation).toContainText("A confirmation with a calendar invite is on its way");

  const { rows } = await db.query("select guest_name, guest_notes from bookings where host_id = $1", [
    host.id,
  ]);
  expect(rows).toEqual([{ guest_name: "Ada Lovelace", guest_notes: "Looking forward to it." }]);

  // A second guest no longer sees that time.
  const next = await newGuest();
  await next.goto(`/${host.username}/intro`);
  await openDay(next, day); // the same day as the booking, in its own month (Day 33 story 1)
  await expect(timeButtons(next).first()).toBeVisible();
  expect(await timeButtons(next).allInnerTexts()).not.toContain(time);
});

test("two guests confirm the same time at once: exactly one gets it", async ({ host, newGuest, db }) => {
  const [a, b] = [await newGuest(), await newGuest()];
  const timeA = await chooseTime(a, host);
  const timeB = await chooseTime(b, host);
  expect(timeA).toBe(timeB);
  await fillDetails(a, "Guest A", guestEmail("A"));
  await fillDetails(b, "Guest B", guestEmail("B"));

  // Both clicks go out together; the per-host lock and the exclusion constraint decide.
  await Promise.all([a, b].map((p) => p.getByRole("button", { name: "Confirm booking" }).click()));

  const outcome = (page: typeof a) =>
    Promise.race([
      page
        .getByRole("heading", { name: /^You're booked/ })
        .waitFor()
        .then(() => "booked"),
      page
        .getByText(/Someone just booked that time/)
        .waitFor()
        .then(() => "told it was taken"),
    ]);
  expect((await Promise.all([outcome(a), outcome(b)])).sort()).toEqual(["booked", "told it was taken"]);

  // The loser's details are kept for their next try (Day 9).
  const loser = (await a.getByText(/Someone just booked/).isVisible()) ? a : b;
  await expect(loser.getByText("your details are kept")).toBeVisible();

  const { rows } = await db.query("select count(*)::int as n from bookings where host_id = $1", [host.id]);
  expect(rows[0].n).toBe(1);
});

test("pages that don't exist return a real 404 status, not just a not-found page", async ({
  host,
  newGuest,
  db,
}) => {
  const guest = await newGuest();
  const notFound = guest.getByRole("heading", { name: "This page could not be found." });
  const statusOf = async (path: string) => (await guest.goto(path))?.status();

  // proxy.ts checks the database before the page streams (Day 12), so these are 404s, not "200 + noindex".
  expect(await statusOf("/nobody-here-at-all")).toBe(404);
  await expect(notFound).toBeVisible();
  expect(await statusOf(`/${host.username}/no-such-meeting`)).toBe(404);
  expect(await statusOf("/Not%20A%20Username")).toBe(404);
  expect(await statusOf(`/${host.username}`)).toBe(200);
  expect(await statusOf(`/${host.username.toUpperCase()}/INTRO`)).toBe(200); // URLs are case-insensitive

  await db.query("update event_types set is_active = false where id = $1", [host.eventTypeId]);
  expect(await statusOf(`/${host.username}/intro`)).toBe(404);
  await expect(notFound).toBeVisible();
  // The profile still exists, with nothing to book.
  expect(await statusOf(`/${host.username}`)).toBe(200);
  await expect(guest.getByText("No meetings available to book right now.")).toBeVisible();
});

test("security headers are on every response", async ({ request, host }) => {
  for (const path of ["/", `/${host.username}/intro`, "/api/slots"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["content-security-policy"], path).toBe("frame-ancestors 'none'");
    expect(headers["x-frame-options"], path).toBe("DENY");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
  }
});

test("the slots API rejects bad input", async ({ request, host }) => {
  const base = `/api/slots?username=${host.username}&slug=intro`;
  // Dates that don't parse are a 400, not a crash (Day 12 story).
  expect((await request.get(`${base}&from=bad&to=bad`)).status()).toBe(400);
  // A two-year range is refused (at most 62 days per request).
  expect((await request.get(`${base}&from=2026-11-01T00:00:00Z&to=2028-11-01T00:00:00Z`)).status()).toBe(400);
  expect(
    (
      await request.get(
        `/api/slots?username=${host.username}&slug=nope&from=2026-11-01T00:00:00Z&to=2026-11-30T00:00:00Z`,
      )
    ).status(),
  ).toBe(404);
});

test("booking emails: guest and host each get one with a calendar invite", async ({ host, newGuest }) => {
  const email = guestEmail("Grace");
  await book(await newGuest(), host, "Grace Hopper", email);
  const [guestMail] = await waitForEmails(email, 1);
  const [hostMail] = await waitForEmails(host.email, 1);
  expect(guestMail!.ics).toContain("METHOD:REQUEST");
  expect(guestMail!.html).toMatch(/\/booking\/[A-Za-z0-9_-]{43}/); // the guest's manage link
  expect(hostMail!.html).not.toMatch(/\/booking\/[A-Za-z0-9_-]{43}/); // the host never gets it
  expect(hostMail!.html).toContain(email);
});

test("picking another day from the details form keeps what the guest typed", async ({ host, newGuest }) => {
  const guest = await newGuest();
  await chooseTime(guest, host);
  const email = guestEmail("Ada");
  await fillDetails(guest, "Ada Lovelace", email);

  // Another day in the calendar, while the form is open: back to that day's times. (In the next month if this
  // one has no other day left: CI failed on a Saturday night, 28 November, with only Monday the 30th.)
  await openAnotherDay(guest);
  await timeButtons(guest).first().click();
  await guest.getByRole("button", { name: "Continue" }).click();

  // Day 20 fix: these used to come back empty.
  await expect(guest.getByLabel("Name", { exact: true })).toHaveValue("Ada Lovelace");
  await expect(guest.getByLabel("Email", { exact: true })).toHaveValue(email);
});

test("a month with no free times left opens on the next month, with a day picked", async ({
  host,
  newGuest,
  db,
}) => {
  // The last evening of a month, on any day: the rest of this month is blocked (Dhaka, the host's and the
  // browser's clock). Before the fix the page opened on this month saying "Try the next month", and every
  // test that books failed on 30 November after 5 PM (Day 33 follow-up story).
  await db.query(
    `insert into date_overrides (user_id, date)
     select $1, d::date from generate_series(
       (now() at time zone 'Asia/Dhaka')::date,
       (date_trunc('month', now() at time zone 'Asia/Dhaka') + interval '1 month - 1 day')::date,
       interval '1 day') d`,
    [host.id],
  );
  // Next month on Dhaka's calendar (the test machine's own clock is UTC on CI: a different month 6 hours a month).
  const [year, month] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
  })
    .format(new Date())
    .split("-")
    .map(Number);
  const nextMonth = new Date(Date.UTC(year!, month!, 1)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  const guest = await newGuest();
  await guest.goto(`/${host.username}/intro`);
  await expect(guest.locator('h3[aria-live="polite"]')).toHaveText(nextMonth); // the calendar's month
  await expect(timeList(guest)).toBeVisible();
  await expect(guest.getByText(/^No free times in/)).toHaveCount(0);

  // Going back is still possible (the guest's choice), and then the message is honest about it.
  await guest.getByRole("button", { name: "Previous month" }).click();
  await expect(guest.getByText(/^No free times in/)).toBeVisible();
});
