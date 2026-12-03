# Day 39: Moving a booking over the API (server half of 1.1.0)

**Result:**

- **`GET /api/v1/bookings/{id}/free-times?from=…&to=…`** (read scope): where a booking can move to, at most 14
  days per request (the app asks a week at a time). The booking page's own free times: the meeting type's hours,
  notice and buffers, every host of THIS meeting, their other meetings and Google Calendars, with the booking's
  own time freed so the times around it show. `{ durationMinutes, slots: [{ start, end }] }`, UTC instants.
- **`POST /api/v1/bookings/{id}/move`** `{ "start": "…" }` (write scope): the web Move button's function
  (`rescheduleBookingAsHost`): every host's Google Calendar read live (fail closed), the hosts' locks, the re-check,
  the exclusion constraint. Moved by hand: the guest gets "Sakif moved your meeting", co-hosts an email and a
  notification, Google Calendar follows. Answers the booking as it is now.
  - **Safe to repeat:** a booking already at `start` answers `200` and starts nothing (no second email).
  - **New problem codes:** `slot_unavailable` (409: not free, or just taken: reload the times) and
    `calendar_unavailable` (503 with `Retry-After: 30`). `not_changeable` (409) for cancelled, started, or a
    switched-off meeting type, with the reason in `detail`.
- **`actions.move`** on every booking (confirmed and not started), like `cancel`.
- **One function for free times:** `src/server/free-times.ts` (`findFreeTimes`). The booking page's `/api/slots`,
  the booking assistant's search, MCP's `find_free_times` (and its two "is this time free?" pre-checks) and the new
  endpoint all go through it. Three copies became one, and the app's didn't become a fourth.
- **OpenAPI** (`/api/v1/openapi.json`), `docs/api.md`, and two Bruno requests (**Free times**, **Move booking**).
- **Checks:** 9 new unit tests (8 for the endpoints over a real database, 1 for a co-host moving a team meeting),
  each key one made to fail by breaking the code on purpose; the API, MCP, AI, team and manage-booking suites; the
  input schemas in the never-throws property test; 6 browser specs (booking, manage, move, round-robin, team
  meetings, assistant) against a fresh production build, since `/api/slots` changed underneath; typecheck, lint,
  format. No migration, no new environment variable.

## 1. Decisions

### Two endpoints, shaped like the web's Move page

The web's Move page asks for free times (`/api/slots?move=…`), shows them, and calls the move. The app does the
same over the API:

- **Free times are a read** (`bookings:read`), so a token that can only read could still show them. The move is
  a write (`bookings:write`): it emails the guest.
- **`POST /move`, not `PATCH /bookings/{id}` with a new `start`.** Moving isn't editing a field: it has side
  effects (emails, Google, notifications) and rules (the hosts must be free). An action resource says so, and it
  matches `/cancel`.
- **UTC instants in, UTC instants out**, like every other endpoint. The app turns them into the host's clock.
- **14 days per request**: each request reads every host's availability and Google Calendar. A week is what the
  screen shows; 14 is MCP's search cap too.

### One function for "free times", not a fourth copy

Before today the same steps existed three times: `/api/slots` (the booking page), `findSlots` in the booking
assistant (Day 32 wrote it as a mirror of `/api/slots`), and MCP's `find_free_times`. MCP's copy had already drifted:
it merged every host's Google busy times into one list, which is right only because a moved round-robin meeting
has one host. The app's Move screen would have been a fourth copy.

`findFreeTimes(db, calendar, eventType, range, now, { moving })` holds the steps once:

1. the hosts' Google busy times (cached): everyone's for a personal or collective type (one unreadable calendar
   = no answer), each host's apart for round-robin (an unreadable one sits out);
2. a moved booking's own time and Google event freed;
3. `getBookingCalendar` (rules, bookings, buffers, notice; Day 1's `generateSlots` underneath).

It returns `{ ok: false, error: "calendar_unavailable" }` instead of throwing for Google, so each caller decides
what that means for it: `503` on the page and the API, "try again" from the assistant and the MCP tool.

### The move itself isn't duplicated either

`moveBookingTo` calls `rescheduleBookingAsHost`, the function behind the web's Move button, Claude's
`reschedule_booking` and (through `moveBooking`) the guest's own reschedule. Every guarantee comes with it: Google
read live before the lock, every host's lock in sorted order, the re-check, the constraint, `changed_by_host_id`.
The API adds only what's specific to an HTTP client: the retry answer and the error codes.

### Error codes the app can act on

The app does something different for each:

| Code                   | Means                                                       | The app                       |
| ---------------------- | ----------------------------------------------------------- | ----------------------------- |
| `slot_unavailable`     | That time isn't free (taken meanwhile, or not on the rules) | Reload the times, say so      |
| `not_changeable`       | Cancelled, started, or the type switched off                | Back to the booking, show why |
| `calendar_unavailable` | Google can't be read; nothing moved                         | "Try again in a moment"       |

The plan called the first one `slot_taken`. The server can't tell "just taken" from "never free" (a hand-written
request for 23:30), and the app does the same thing for both, so it's named for what the server knows (story 4).

### No new rate limit

The app is the host's own screen, like the dashboard, whose Move button has no limit of its own (session only).
The API's per-host limit (300 per 10 minutes) already applies. MCP's moves have a daily cap because a model
makes them; a person tapping a button doesn't need one.

### Nothing breaks for the app already installed

1.0.0 doesn't call the new endpoints, but it reads bookings, which gained `actions.move`. Its models ignore
unknown fields (json_serializable's default), and its `ApiProblem` reads `code` as a plain string, so new codes
can't crash it. Responses may gain fields in v1 (`docs/api.md`); this is that rule in practice (story 5).

## 2. Files

```
src/server/free-times.ts                      findFreeTimes: the one way free times are worked out
src/app/api/slots/route.ts                    uses it (the booking page)
src/server/ai/ask.ts                          uses it (the booking assistant)
src/server/mcp/tools.ts                       uses it (find_free_times, and the book/reschedule pre-checks)
src/server/api/handlers.ts                    listFreeTimes, moveBookingTo, actions.move, ApiDeps.calendar
src/server/api/endpoint.ts                    the two routes; slot_unavailable 409, calendar_unavailable 503
src/server/api/schemas.ts                     FreeTimes, MoveRequest, the range (14 days), the new codes
src/server/api/openapi.ts                     both operations
src/server/api/index.ts                       Google Calendar wired in (calendarBusy)
src/app/api/v1/bookings/[id]/free-times/route.ts, …/move/route.ts
src/lib/api.ts                                MAX_FREE_TIMES_DAYS = 14
src/server/api/endpoint.test.ts               8 tests
src/server/team-booking.test.ts               a co-host's free times and move
src/lib/validation/never-throws.property.test.ts   the two new input schemas
bruno/09 Free times.bru, bruno/10 Move booking.bru
docs/api.md, docs/deploy.md (step 29), README, backlog, handoff
```

## 3. Likely interview questions

- **Why POST /move rather than PATCH the booking's start?** Moving has side effects (emails, Google, notifications)
  and conditions (every host free, under locks). PATCH suggests editing a field; an action endpoint says what
  happens, and matches `/cancel`.
- **How is a lost response handled?** The app may resend the same move. The handler sees the booking already at
  that start and answers 200 with it, without a second job, so the guest gets one email. If the retry races the
  first try, the loser re-reads the booking after its refusal and answers the same 200.
- **What stops two people moving into the same time?** Not this endpoint: the shared move function. Every host's
  lock in sorted order, a re-check under the locks, and Postgres's exclusion constraint as the last guard. The
  loser gets `slot_unavailable` and reloads the times.
- **Why are free times read from a cache but the move from Google live?** Showing a time a minute old costs
  nothing: the move re-checks. Writing on a minute-old answer could double-book. Reads are cheap and forgiving;
  writes are strict.
- **You had three copies of the free-times logic. How did you merge them without breaking anything?** Took the most
  complete one (`/api/slots`, which handled round-robin) as the function, moved the others onto it, and ran their
  existing tests unchanged. One failed, on an error path: that showed exactly where behaviour had changed (story 2).
- **How do you change an API without breaking the app already on phones?** Add, never remove or rename: a new
  field, new endpoints, new error codes. Checked that the installed app ignores unknown fields and treats error
  codes as strings.

## 4. Stories (problems hit and how they were solved)

### 1. The fourth copy

**Problem:** the app needed "free times for a move". MCP's `find_free_times` already had it, `/api/slots` had it,
and the booking assistant had a copy of `/api/slots` (Day 32). Copying one more time was the easy path, and the
copies had already drifted: MCP merged every host's busy times into one list, which works only because a moved
round-robin meeting has a single host.

**What I did:** one function, `findFreeTimes`, built from the most complete copy (`/api/slots`), and moved all
three onto it before writing the new endpoint. The new endpoint is then a few lines.

**Lesson:** when a fourth caller needs the same logic, that's the moment to merge, before writing it. Each copy is
a rule that has to be fixed in N places, and the drift is already there by the time you look.

### 2. The refactor changed an error path

**Problem:** after the merge, one existing test failed: MCP's `find_free_times` "says so when Google Calendar can't
be read". Its fake Google throws a plain `Error`. The old tool caught any error and said "can't be read, try
again"; the shared function only translates Google's own `CalendarUnavailableError` and lets anything else through.

**What I did:** kept the tool's behaviour at the tool (a `.catch` turning any failure into its "try again" answer),
and kept the shared function strict: a database error on the booking page should be a 500 and a Sentry report, not
a misleading "your calendar can't be read".

**Lesson:** a refactor should keep behaviour at the edges, and the tests that fake failures show where the edges
are. Decide per caller; don't loosen the shared code to fit one of them.

### 3. Tests that passed on the first run

**Problem:** all eight endpoint tests passed the first time. A test that has never failed hasn't proved it can.

**What I did:** broke the code twice on purpose (the Day 20 rule). Without `moving` in the free-times call, the
"its own time is free again" test failed (`04:00` missing). Without the "already there" check, the repeat test
failed (the job started twice). Then put the code back.

**Lesson:** the two properties a user would notice (seeing your own slot, getting one email) each have a test that
has been seen failing.

### 4. A name the server couldn't keep

**Problem:** the plan called the conflict `slot_taken`. Writing the handler, the shared function answers
`slot_unavailable` both when another meeting took the time and when the time was never bookable (outside the
hours, off the 30-minute grid, in the past). It can't honestly say "taken".

**What I did:** named the code `slot_unavailable`, with a `detail` that covers both ("That time isn't free any
more. Pick another."). The app's reaction is the same either way: reload the times.

**Lesson:** an error code is a promise about what happened. Name it for what the server knows, and choose the
granularity by what the client will do differently.

### 5. Checking the oldest client first

**Problem:** every booking now has `actions.move`, and the problem codes gained two values. Version 1.0.0 is on
phones and reads bookings; if its models rejected unknown fields, or its error type switched over a closed set of
codes, the server deploy would break it before 1.1.0 existed.

**What I did:** read the app's code before shipping: the freezed/json_serializable models ignore unknown keys
(the default), and `ApiProblem.code` is a `String`. Nothing to change; the reasoning is in this doc and
`docs/api.md` already says responses may gain fields.

**Lesson:** the server deploys before the app updates, so every API change is tested first against the version
people already have.
