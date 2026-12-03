/**
 * Day 38: a timezone with one offset all year, for E2E tests that work out times by hand ("Sakif works 9–5 in
 * Dhaka, Grace 9–5 here: both only between 09:00 and 11:00 UTC, 3–5 PM in Dhaka").
 *
 * These specs used Europe/London, which is on UTC+1 from late March to late October: every one of them would
 * have failed from 28 March 2027 (Day 38 story 1). Reykjavik is on UTC+0 all year, with no summer time.
 * Summer time itself is tested where it belongs, in the slot-generation unit tests.
 */
export const GMT_ALL_YEAR = { timeZone: "Atlantic/Reykjavik", city: "Reykjavik" } as const;

/** The UTC offset of `timeZone` at `at`, in minutes. Intl writes it "GMT", "GMT+00:00" or "GMT+05:30" by version. */
function offsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at);
  const text = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(text);
  if (!match) throw new Error(`Unexpected offset "${text}" for ${timeZone}`);
  const [, sign, hours = "0", minutes = "0"] = match;
  return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

// Checked when a spec imports this file, so a zone with summer time (or not on UTC+0) fails every spec that
// relies on it at once, with this message, instead of one spec at a time months later.
const year = new Date().getUTCFullYear();
const january = offsetMinutes(GMT_ALL_YEAR.timeZone, new Date(Date.UTC(year, 0, 15, 12)));
const july = offsetMinutes(GMT_ALL_YEAR.timeZone, new Date(Date.UTC(year, 6, 15, 12)));
if (january !== 0 || july !== 0) {
  throw new Error(
    `${GMT_ALL_YEAR.timeZone} must be on UTC+0 all year for the team specs' hand-worked times ` +
      `(January ${january} min, July ${july} min). Pick a zone without summer time.`,
  );
}
