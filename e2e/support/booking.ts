import { randomBytes } from "node:crypto";
import { expect, type FrameLocator, type Page } from "@playwright/test";
import type { Host } from "../fixtures";

/*
 * Steps a guest takes, written once. Locators go by role and accessible name,
 * the way a screen reader user would find things, so a test that passes also
 * says the page is usable without seeing it.
 */

/** Where the booking widget is: a page, or the iframe of the embed on another site (Day 27). */
export type Widget = Page | FrameLocator;

/** The list of start times for the selected day. */
export const timeList = (page: Widget) => page.getByRole("group", { name: /^Times on/ });

/** Start-time buttons (each has aria-pressed); excludes the "Show earlier times" disclosure. */
export const timeButtons = (page: Widget) => timeList(page).locator("button[aria-pressed]:visible");

/** A unique guest email, so this test's emails can't be confused with another test's. */
export const guestEmail = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z]+/g, "-")}-${randomBytes(3).toString("hex")}@example.com`;

/** The calendar's days that have free times: "Friday, 20 November 2026, 16 times available". */
const daysWithTimes = (page: Widget) => page.getByRole("button", { name: /, \d+ times? available$/ });

/**
 * Selects the first day with at least `min` free times, moving to the next month if needed. Returns the day's
 * label ("Friday, 20 November 2026").
 *
 * The page opens on the first day with any free time, which is usually today. Late in the host's working day,
 * today has only a time or two left (the rest are past or inside the minimum notice), and a test that picks the
 * third time, or moves a booking to another time that day, then waits for a button that isn't there. CI failed
 * this way on a run at 3 PM in Dhaka (Day 23 story). Tests choose a day with room, never "today".
 */
export async function openRoomyDay(page: Widget, min = 4): Promise<string> {
  await expect(timeList(page)).toBeVisible(); // the page has loaded its month and picked a day
  for (let months = 0; months < 3; months++) {
    for (const day of await daysWithTimes(page).all()) {
      const label = (await day.getAttribute("aria-label"))!;
      if (Number(label.match(/(\d+) times? available$/)![1]) >= min) {
        await day.click();
        await expect(day).toHaveAttribute("aria-pressed", "true");
        return label.split(", ").slice(0, 2).join(", ");
      }
    }
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(daysWithTimes(page).first()).toBeVisible();
  }
  throw new Error(`No day with ${min} free times in the next 3 months`);
}

/**
 * Selects a day with free times OTHER than the one selected now, in the next month if this one has none left.
 * Returns its label. Late in a month the visible month can hold only the selected day: on Saturday 28 November
 * the only weekday left was Monday the 30th, and a test that clicked "the first other day" waited forever
 * (Day 31 story 5). Like openRoomyDay, a test never assumes what the calendar shows.
 */
export async function openAnotherDay(page: Widget): Promise<string> {
  for (let months = 0; months < 3; months++) {
    const others = page.getByRole("button", { name: /, \d+ times? available$/, pressed: false });
    if ((await others.count()) > 0) {
      const label = (await others.first().getAttribute("aria-label"))!;
      const day = page.getByRole("button", { name: label, exact: true });
      await day.click();
      await expect(day).toHaveAttribute("aria-pressed", "true");
      return label.split(", ").slice(0, 2).join(", ");
    }
    // Wait for the NEXT month's days, by name: from the details form the change runs inside a view
    // transition, so right after the click the old month (with the selected day) is still on screen.
    const heading = page.locator('h3[aria-live="polite"]'); // the calendar's month (the times column has one too)
    const before = await heading.innerText();
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(heading).not.toHaveText(before);
    const month = await heading.innerText(); // "December 2026", as in each day's label
    await expect(
      page.getByRole("button", { name: new RegExp(` ${month}, \\d+ times? available$`) }).first(),
    ).toBeVisible();
  }
  throw new Error("No other day with free times in the next 3 months");
}

/**
 * Selects a day chosen earlier, on ANOTHER page ("Tuesday, 1 December 2026", as openRoomyDay returns it),
 * moving forward to its month first. A fresh page opens on the month of its first free time, which needn't be
 * the day's: on Monday 30 November the first guest's roomy day was 1 December, and the second guest's page,
 * still on November, waited for a button that wasn't there (Day 33 story).
 */
export async function openDay(page: Widget, label: string): Promise<void> {
  await expect(timeList(page)).toBeVisible(); // the page has loaded its month and picked a day
  const month = label.split(" ").slice(-2).join(" "); // "December 2026", the calendar heading's format
  const heading = page.locator('h3[aria-live="polite"]'); // the calendar's month (the times column has one too)
  for (let months = 0; months < 3 && (await heading.innerText()) !== month; months++) {
    const before = await heading.innerText();
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(heading).not.toHaveText(before);
  }
  await expect(heading).toHaveText(month);
  const day = page.getByRole("button", { name: new RegExp(`^${label}, `) });
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
}

/** Opens the host's booking page, picks the `nth` free time on a day with room, continues. Returns its label. */
export async function chooseTime(page: Page, host: Host, nth = 0): Promise<string> {
  await page.goto(`/${host.username}/intro`);
  await openRoomyDay(page);
  const button = timeButtons(page).nth(nth);
  const label = (await button.innerText()).split("\n")[0]!;
  await button.click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
  return label;
}

export async function fillDetails(page: Widget, name: string, email: string) {
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
}

/** The whole happy path: pick the first time, fill in, confirm. Returns the time's label. */
export async function book(page: Page, host: Host, name: string, email: string): Promise<string> {
  const time = await chooseTime(page, host);
  await fillDetails(page, name, email);
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByRole("heading", { name: /^You're booked/ })).toBeVisible();
  return time;
}

/** Horizontal overflow in CSS pixels (0 = nothing sticks out sideways). */
export const sidewaysOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
