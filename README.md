# MeetReady

A meeting scheduler in the style of Calendly, with AI built in. A host sets their meeting types and weekly hours
and shares a link. Guests see free times in their own timezone and book one. Guests can also describe a time in
their own words, and the host can book or check meetings from Claude.

**Live:** [meetreadyv2.vercel.app](https://meetreadyv2.vercel.app). Try a booking page:
[meetreadyv2.vercel.app/sakifazwad18/intro](https://meetreadyv2.vercel.app/sakifazwad18/intro)

![A guest types "Next week, a morning. I'm in London", gets three real free times, and picks one; the page switches to that day and time](docs/images/booking-assistant.gif)

## Highlights

- **Double booking can't happen, even in a race.** The booking re-checks the time, takes a per-host lock, and
  Postgres has an exclusion constraint as the last guard. Tests start two bookings at the same moment against real
  Postgres to prove it. ([Day 4](docs/day-04.md))
- **Timezones are handled correctly, DST included.** Free times come from one pure function that is tested with
  property-based tests. The booking page, emails, the AI assistant and the MCP tools all use that function.
  ([Day 1](docs/day-01.md), [Day 9](docs/day-09.md))
- **An AI booking assistant that can't make up times.** The model turns the guest's sentence into a search. Code
  checks the search and runs it through the slot function. Suggested times come from the tool's results, never from
  the model's text. ([Day 19](docs/day-19.md), [Day 20](docs/day-20.md))
- **A voice assistant that proposes, and a person confirms.** Hold the mic on the dashboard and say "move my 3 PM
  with Ada to Friday morning". Whisper turns it into text, and a model plans with the same tool functions Claude
  uses over MCP, run in "ask first" mode, so every check runs and nothing is written. What's read back comes from
  the database, and Confirm is a click carrying a sealed, five-minute plan the model never sees. ([Day 40](docs/day-40.md))
- **An MCP server, so Claude can read, book, move and cancel meetings.** MeetReady is its own OAuth 2.1 server, with
  Client ID Metadata Documents, PKCE, tokens bound to the server and rotating refresh tokens. Where the client
  supports it, every change needs a confirm form that the model can't fill in.
  ([Day 21](docs/day-21.md), [Day 22](docs/day-22.md), [Day 24](docs/day-24.md))
- **A Flutter app for hosts, on the same OAuth server.** Sign-in through the system browser with PKCE, one token
  refresh at a time (refresh tokens rotate), the week on the host's own clock, buttons decided by the server, and
  push notifications that never show a guest's notes. Released from a tag as a signed APK with build provenance.
  ([Mobile app](#mobile-app), Days 33–37)
- **A booking widget for any website, inline or as a popup.** A small script with no dependencies frames one page
  that only that route allows to be framed. Messages are checked by origin and by source, and never carry the
  guest's details. The frame resizes itself, and Escape works from inside it. ([Day 27](docs/day-27.md))
- **AI meeting briefs with five layers of protection against prompt injection,** plus a cost log for every call
  and evals against the real model. ([Day 18](docs/day-18.md))
- **Production work around the core.** Google Calendar sync with Meet links, background jobs with retries, rate
  limits, and Sentry with a privacy scrubber. About 1,000 unit tests, 63 browser tests and 53 Flutter tests run in
  CI.
  ([Days 11–17](#design-notes))

## Screenshots

|                                          Booking page, after the assistant answered                                           |                          On a phone                           |
| :---------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------: |
| ![Booking page with the assistant's three suggestions and the chosen time selected in the grid](docs/images/booking-page.png) | ![The booking page on a phone](docs/images/booking-phone.png) |

**The host's dashboard.** The next seven days on the daylight band: working hours are outlined and meetings are
filled in.

![Host dashboard with the booking link and the next seven days](docs/images/dashboard.png)

**Bookings, with the AI brief.** The meeting with Grace was booked through Claude, and the badge says so.

![Bookings list with an AI meeting brief and a "Booked by you through Claude" badge](docs/images/bookings.png)

**Insights.** How meetings went over the last weeks or months, grouped in the host's timezone by Postgres: held,
missed and cancelled per week, the rates, popular times under the day's own sky, and meetings per type.

![Insights: stat tiles, meetings per week, popular times by weekday and hour, and meetings per type](docs/images/insights.png)

**On someone else's website.** The same booking page as a popup over a host's own site (here a test page on
another origin). Guides for site owners: [docs/embed.md](docs/embed.md).

![The booking calendar open as a popup over another website, with a close button](docs/images/embed.png)

**Connecting Claude.** The host pastes one address into Claude and approves it on MeetReady's own consent page.
They can disconnect from the dashboard at any time.

| ![Consent page: Claude wants to use your MeetReady account](docs/images/consent.png) | ![The AI assistants section of the dashboard, with Claude connected](docs/images/dashboard-assistants.png) |
| :----------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------: |

Claude booking a meeting through MeetReady's MCP server, with the confirm step:
![Claude booking a meeting through MeetReady's MCP server, with the confirm step](docs/images/claude.png)

## Mobile app

MeetReady for hosts on Android, built with Flutter: the week on the host's own clock, each booking's details with
the AI brief, cancel and no-show, and a notification when a guest books, moves or cancels. It talks to the web app
through a versioned REST API ([docs/api.md](docs/api.md)).

**[Download the latest release](https://github.com/SakifAzwad/MeetReady-V2/releases/latest)** (Android 7 or newer,
64-bit ARM). It isn't on Google Play yet: the release page says how to install it and how to check the file (its
SHA-256, a signed build provenance, the signing certificate).

|                                                  This week, on the host's clock                                                  |                                                   A booking, with the AI brief                                                    |                                                        A guest just booked                                                        |
| :------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------: |
| <img src="docs/images/app-agenda.png" width="250" alt="The app's agenda: this week's meetings, day by day, on the host's clock"> | <img src="docs/images/app-booking.png" width="250" alt="A booking's details: the guest, their own time, the AI brief, Join Meet"> | <img src="docs/images/app-notification.png" width="250" alt="The notification shade: New booking, the guest's name and the time"> |

A guest books on the laptop. Seconds later the host's phone shows the notification, and a tap opens that booking:

<img src="docs/images/app-notification.gif" width="320" alt="A notification arrives on the phone's home screen; a tap opens the booking with the AI brief">

Worth reading in [`mobile/`](mobile/README.md):

- **Sign-in** ([Day 34](docs/day-34.md)): the system browser with PKCE, tokens in Keystore-backed storage, and
  ONE refresh at a time, because a rotating refresh token works once and two parallel refreshes sign the host out.
- **The server decides the buttons** ([Day 35](docs/day-35.md)): Cancel and No-show come from the booking's
  `actions`, re-asked when the meeting starts and ends, instead of a second copy of the rules in Dart.
- **Notifications** ([Day 36](docs/day-36.md)): the booking's background job calls FCM over plain `fetch` with a
  JWT signed by `node:crypto`. A retried send replaces itself on the phone, and a phone belongs to whoever signed
  in on it last.
- **Releases** ([Day 37](docs/day-37.md)): pushing a tag `mobile-vX.Y.Z` checks it against `pubspec.yaml` and
  the changelog, builds the signed APK, checks its version and certificate, attests where it came from, and
  publishes an immutable GitHub Release.

## Architecture

```mermaid
flowchart LR
  guest["Guest's browser"] --> pages
  site["A host's own website<br/>(embed.js)"] -->|"iframe of /embed"| pages
  host["Host's browser"] --> pages
  claude["Claude or another<br/>MCP client"] -->|"MCP + OAuth 2.1"| mcp
  phone["MeetReady app<br/>(Flutter, Android)"] -->|"REST + OAuth 2.1"| rest

  subgraph app["Next.js on Vercel"]
    direction TB
    pages["Pages and<br/>server actions"]
    mcp["MCP server<br/>/api/mcp"]
    rest["REST API<br/>/api/v1"]
    oauth["Better Auth<br/>login + OAuth server"]
    slots["Slot function<br/>(pure)"]

    pages --> slots
    mcp --> slots
    mcp -.->|checks token| oauth
    rest -.->|checks token| oauth
  end

  subgraph data["Data"]
    direction TB
    pg[("Postgres on Neon<br/>exclusion constraint")]
    redis[("Upstash Redis<br/>rate limits, cache")]
  end

  subgraph services["Services"]
    direction TB
    groq["Groq<br/>assistant, briefs"]
    inngest["Inngest<br/>background jobs"]
    google["Google Calendar<br/>busy times, events"]
    resend["Resend<br/>emails"]
    sentry["Sentry<br/>errors"]
    fcm["Firebase Cloud Messaging<br/>notifications"]

    inngest --> google
    inngest --> resend
    inngest --> fcm
  end

  fcm -.->|push| phone

  pages --> pg
  pages --> redis
  pages --> groq
  pages --> inngest
  pages --> sentry
```

The slot function is the centre. It takes working hours, bookings and Google busy times and returns free times,
with no database or clock inside it. Every surface asks it, so the booking page, the AI assistant and Claude can
never disagree about when the host is free. Writing to Google Calendar, sending emails and notifying the host's phone run as
background jobs with retries, so a booking is saved first and a slow service can't lose it.

## AI features

| Feature                                       | What the model does                                                                                                                    | What code does                                                                                                                                     | Docs                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Meeting brief** for the host                | Writes a summary, an agenda and what to prepare                                                                                        | Structured output checked with Zod, guest text treated as data, a cost log for every call                                                          | [Day 18](docs/day-18.md)                                                     |
| **Booking assistant** for guests              | Turns "Wednesday morning, I'm in London" into a search                                                                                 | Checks the search, runs the slot function, returns up to three real times. Suggests only, never books                                              | [Day 19](docs/day-19.md), [Day 20](docs/day-20.md)                           |
| **Voice assistant** for the host              | Picks the meeting and the day from what Whisper heard; proposes a move (a range of times) or a cancel, usually in one call             | Picks the free time, runs every check before a proposal, one change at most, reads it back from the database, a sealed plan and a click to confirm | [Day 40](docs/day-40.md)                                                     |
| **MCP server** for Claude, ChatGPT and others | Calls `list_event_types`, `find_free_times`, `list_bookings`, `get_booking`, `book_meeting`, `reschedule_booking` and `cancel_booking` | OAuth scopes for reading and changing, the booking page's own rules, a confirm form per change, safe retries, cleaned text to guests               | [Day 21](docs/day-21.md), [Day 22](docs/day-22.md), [Day 24](docs/day-24.md) |

Models run on Groq through the Vercel AI SDK. Unit tests use a scripted fake model and the browser tests use a fake
Groq server, so CI never calls a real model. `npm run eval` checks the prompts against the real one.

## Stack

Next.js 16 (App Router, Cache Components) · TypeScript (strict) · PostgreSQL on Neon · Drizzle ORM · Better Auth
(Google login and OAuth 2.1 server) · Zod · shadcn/ui-style components (Radix) · React Hook Form · date-fns +
`@date-fns/tz` · Vercel AI SDK + Groq · MCP TypeScript SDK · Inngest · Upstash Redis · Google Calendar API ·
Resend · Sentry · Vitest + fast-check · PGlite (Postgres in-process for tests) · Playwright · GitHub Actions ·
Flutter (Riverpod, go_router, dio, freezed) · Firebase Cloud Messaging

## Getting started

```bash
npm install
cp .env.example .env.local   # Next.js
cp .env.example .env         # drizzle-kit
# fill in DATABASE_URL, BETTER_AUTH_SECRET and the Google OAuth client (see .env.example)

npm run db:migrate           # applies drizzle/*.sql (incl. the no-overlap constraint)
npm run dev
```

Everything else (Groq, Upstash, Inngest, Resend, Sentry) is optional in development. Without a key, that feature is
off or falls back: emails are saved as HTML files in your temp folder, background jobs run inline, and the AI
features are turned off.

## Scripts

| Script                                        | What it does                                                         |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `npm test`                                    | Unit, property-based and database tests (no external DB needed)      |
| `npm run test:e2e`                            | Browser tests: production build + real Postgres (see below)          |
| `npm run typecheck` / `lint` / `format:check` | Same checks CI runs                                                  |
| `npm run db:generate`                         | New migration from `src/db/schema.ts`                                |
| `npm run db:studio`                           | Browse the database                                                  |
| `npm run eval`                                | AI evals against the real model (needs `GROQ_API_KEY`)               |
| `npm run shots`                               | Retakes the README screenshots and GIF from demo data (needs ffmpeg) |

## End-to-end tests

Playwright drives Chromium through the real flows against `next build` + `next start` on port 3100 and a throwaway
database. The flows include booking, the two-guest race, rescheduling and cancelling from the email link, booking
questions, phone layouts, the assistant, and connecting an MCP client and booking through it. Google and Groq are
replaced by small fake servers.

```bash
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17   # or any local Postgres
npx playwright install chromium                                        # once
npm run test:e2e                                                       # wipes and migrates meetready_e2e, builds, runs
```

`E2E_SKIP_BUILD=1` reuses the last build; `E2E_BROWSER_CHANNEL=chrome` uses your installed Chrome;
`E2E_DATABASE_URL` points elsewhere (its database name must contain `e2e`). Failures keep a trace:
`npx playwright show-trace test-results/<test>/trace.zip`.

## Design notes

Each day of the build has its own write-up with the decisions, the reasons and the bugs found along the way.

- [Day 1: setup, schema, slot generation](docs/day-01.md): timezone model, DST handling, the exclusion
  constraint, and why slot generation is a pure function.
- [Day 2: Google login, onboarding, authorization](docs/day-02.md): sessions, the three authorization
  layers, username rules, open-redirect protection.
- [Day 3: Event types and availability](docs/day-03.md): owner-scoped CRUD (IDOR tests), transactional
  schedule saves, forms with shared Zod schemas, and the bugs a real-browser run found.
- [Day 4: The public booking page](docs/day-04.md): three layers against double booking (re-check, per-host
  advisory lock, exclusion constraint), proven with deterministic race tests on real Postgres.
- [Day 5: Emails, invites, cancel and reschedule](docs/day-05.md): hashed guest manage tokens, `.ics` invites
  (UID/SEQUENCE/METHOD), emails sent with `after()`, a migration that's safe on existing data.
- [Day 6: Design, "Daylight"](docs/day-06.md): a design system where colour means time of day, the daylight
  band (same code as slot generation), two timezones on one timeline, landing page and dashboard.
- [Day 7: Brand, landing page and motion](docs/day-07.md): a logo built from the band, icons and link
  previews, a full landing page, account menu, 404/error pages, and view transitions that explain each change.
- [Day 8: UX upgrades from review](docs/day-08.md): timezone search from tz database data, the booking form
  in place, "in your daytime", week paging with booked/free hours, and "share times by text".
- [Day 9: Real daylight and scrubbing](docs/day-09.md): NOAA sunrise/sunset on every band (polar cases
  tested), hover/drag/keyboard time comparison, night times folded away, focus and 12h/24h fixes.
- [Day 10: Custom booking questions](docs/day-10.md): questions as jsonb on the event type, answers stored as a
  snapshot, one Zod schema built from the questions on both sides, and an ETag-style version for questions that
  change mid-booking.
- [Day 11: Browser tests in CI](docs/day-11.md): Playwright against the production build and real Postgres, a
  fresh host per test so everything runs in parallel, signed-in sessions without Google, and the bugs it found.
- [Day 12: Ready to deploy](docs/day-12.md): migrations on deploy (direct connection, advisory lock), real 404s
  from Proxy, security headers, the app URL from Vercel, smoke tests on the live site, and a Zod 4 trap.
- [Day 13: Error monitoring](docs/day-13.md): Sentry on server and browser, a privacy scrubber proven against
  real reports (tokens, emails, query values), Sentry v11's collect-everything defaults turned off, and the app's
  real address in the UI.
- [Day 14: Rate limiting](docs/day-14.md): Upstash Redis with a sliding window, limits keyed by what's abused
  (IP, guest inbox, manage token), fail open with reporting, hashed keys, IPv6 per /64, and one IP per E2E visitor.
- [Day 15: Google Calendar, busy times](docs/day-15.md): incremental OAuth on the Google login, free/busy only (no
  event details), busy times into the same pure slot function, fail closed at booking and cached for showing, and a
  fake Google for E2E. Follow-up: privacy policy and terms, so the Google app can be published.
- [Day 16: Google Calendar, writing](docs/day-16.md): each booking becomes an event with a Meet link, one
  idempotent "make Google match" sync for book/move/cancel/Retry, no duplicate invites, and reschedules that
  aren't blocked by their own event.
- [Day 17: Background jobs and reminders](docs/day-17.md): Inngest with one step per side effect, idempotency keys,
  automatic retries for Google writes and emails, reminders from a database sweep instead of long sleeps, the
  manage link stored hashed and encrypted, a backfill when a calendar is connected, and an inline fallback.
- [Day 18: AI meeting brief](docs/day-18.md): a summary and agenda for the host from the guest's answers, on Groq's
  free plan through the AI SDK, with structured output, five layers against prompt injection, a cost log per call,
  a fake model for unit tests, and evals against the real model.
- [Day 19: Booking assistant, server side](docs/day-19.md): a guest's sentence becomes a search the model writes
  and code checks, run through our own slot function; up to three real times come from the tool, never the model's
  text. Suggest-only, stateless, its own limits, a scripted fake model, and evals.
- [Day 20: Booking assistant on the page](docs/day-20.md): "Tell us when suits you" above the times; a suggestion
  selects that time in the grid (its day, its month, the guest's named city), a fresh read catches a time taken
  since, and the guest still confirms through the form. A fake Groq server makes the whole path testable in E2E.
- [Day 21: MCP server for AI assistants](docs/day-21.md): MeetReady as its own OAuth 2.1 server (Better Auth, Client
  ID Metadata Documents, PKCE, audience-bound JWTs, rotating refresh tokens), a consent page, four read tools for
  Claude or ChatGPT over the booking page's own slot function, and a Disconnect that works at once.
- [Day 22: Booking through an assistant](docs/day-22.md): `book_meeting` over MCP with the same rules as the booking
  page, a confirm form the model can't fill in (MCP elicitation, where the client supports it), emails that tell the
  guest who scheduled it, safe retries, and a test of the real SDK on both protocol versions.
- [Day 23: README and screenshots](docs/day-23.md): screenshots and the GIF taken by a Playwright script from seeded
  demo data, so they can be retaken after any UI change.
- [Day 24: Cancel and reschedule over MCP](docs/day-24.md): two destructive, idempotent tools for any of the host's
  upcoming bookings, one move core shared with the guest's reschedule, a free-time search that ignores the booking
  being moved, cleaned cancel reasons, and emails and labels that say the host did it, through which assistant.
- [Day 25: Insights, no-shows and the Move button](docs/day-25.md): rates, meetings per week, popular times and
  meetings per type, grouped in the host's timezone by Postgres; no-shows as a column with a check constraint;
  hand-built charts with validated colours, tooltips and table views; a Move button that reuses the booking widget
  in a host mode, with the slots API freeing a booking's own time only for its host.
- [Day 26: Signed webhooks and a theme switcher](docs/day-26.md): booking events POSTed in the Standard Webhooks format (HMAC
  signatures, timestamps, ids), retries through Inngest, SSRF protection when saved and at connect time (DNS
  rebinding), secrets encrypted with a 24-hour rotation overlap. For receivers: [docs/webhooks.md](docs/webhooks.md).
  Then System / Light / Dark, applied before the first paint with no flash, on static pages too.
- [Day 27: A booking widget for other websites](docs/day-27.md): one script, inline or popup, an iframe of
  `/embed/{username}/{slug}` (the only route other sites may frame), `postMessage` checked by origin and by source,
  a frame that fits its content as it changes, Escape passed out of the frame, and a see-through background that
  needed the right `color-scheme` on both sides. For site owners: [docs/embed.md](docs/embed.md). This completes
  Phase 2.
- [Day 28: Teams, roles and invite links](docs/day-28.md): team scheduling, part 1. Teams with an owner and
  members (one owner enforced by a partial unique index), role checks inside each write's own `WHERE`, hashed
  single-use invite links that a link preview can't use up, and two join races fixed two different ways (a
  conditional update for one link, a row lock for the team's size).
- [Day 29: Collective team event types](docs/day-29.md): team scheduling, part 2. Guests see only the times when
  every host is free (each in their own timezone), and the no-double-booking guarantee moves to a
  `booking_hosts` table kept in step by triggers, so Postgres protects every host of every meeting. Locks taken in
  sorted order (a race test deadlocks without it).
- [Day 30: Team meetings for every host](docs/day-30.md): team scheduling, part 3. One Google event in the
  organizer's calendar with the co-hosts invited, moves checked against the meeting's own hosts with every host's
  lock, team meetings on each host's Bookings page, week view, Insights, AI assistant and webhooks, and any host
  may move or cancel one (the others are told who did).
- [Day 31: Round-robin](docs/day-31.md): team scheduling, the last part. Guests see when any host is free; each
  booking goes to the free host with the fewest recent bookings, decided under every host's lock, so a burst of
  simultaneous bookings still splits evenly (a race test shows 1–9 splits without the locks).
- [Day 32: The booking assistant on team pages](docs/day-32.md): the AI box now searches a team's own free times
  (everyone's, or anyone's for round-robin) through the same code as the page, knows only the team's name, can't
  promise a particular host, and has its own budget per team.
- [Day 33: A REST API for the mobile app](docs/day-33.md): Flutter, part 1. A versioned `/api/v1` on the same
  OAuth server as a second resource (an MCP token is refused, and the other way round), the app as a public PKCE
  client registered by a migration, RFC 9457 errors, Disconnect that works on unrevocable JWTs, and an OpenAPI
  document generated from the Zod schemas. For client authors: [docs/api.md](docs/api.md).
- [Day 34: The Flutter host app: sign-in and agenda](docs/day-34.md): Flutter, part 2. `mobile/` signs in through
  the system browser with PKCE, keeps tokens in the Android Keystore-backed secure storage, refreshes ONE at a time
  (rotating refresh tokens work once), tells offline from signed out, and shows the week on the host's own clock
  (DST-safe). 17 Dart tests and a CI workflow for `mobile/`.
- [Day 35: Booking details, cancel and no-show, and the APK from CI](docs/day-35.md): Flutter, part 3. A booking's
  details with the guest's own time and the AI brief labelled, Join Meet, and cancel / no-show buttons driven only
  by the server's `actions` (re-asked at the meeting's start and end), no optimistic updates. CI builds a signed
  release APK on `main` with a stable upload key from secrets. 37 Dart tests.
- [Day 36: Push notifications](docs/day-36.md): Flutter, part 4. A booking reaches the host's phone in seconds:
  the booking's job sends it through Firebase Cloud Messaging (HTTP v1, plain `fetch`, a JWT signed with
  `node:crypto`), never to the host who made the change, with only the type, name and time; a tap opens the booking.
  Phones are a REST resource (a phone belongs to whoever signed in last), Disconnect removes them, and Android's
  tag makes a retried send replace itself. 53 Dart tests.
- [Day 37: The app's first release](docs/day-37.md): Flutter, part 5. A tag `mobile-v1.0.0` publishes the
  signed APK as a GitHub Release from the same workflow as the CI builds (so its version code is above all of
  them), after checking the tag against `pubspec.yaml` and the changelog, and the APK's version and certificate.
  Signed build provenance, an immutable release, install notes that say what Android will ask, and the README's
  phone screenshots and GIF taken over adb by a script.
- [Day 38: Cleanup before the next release](docs/day-38.md): team browser tests on a timezone without summer time
  (four specs would have failed from 28 March), the release job pins the signing certificate, and notification
  errors name Google's reason (`PERMISSION_DENIED: SERVICE_DISABLED`), code words only. Plus why a "leaked" Firebase
  key gets restricted, not rotated.
- [Day 39: Moving a booking over the API](docs/day-39.md): the server half of the app's 1.1.0. Free times for a
  move and a repeat-safe move endpoint (a retry after a lost answer emails nobody twice), with error codes the app
  acts on. Three copies of the free-times logic (booking page, booking assistant, MCP) merged into one function
  first, so the app's didn't become a fourth.
- [Day 40: A voice assistant for the host](docs/day-40.md): hold the mic on the dashboard and say what to change.
  Groq Whisper (silence caught in the browser and by Whisper's own `no_speech_prob`, spellings primed with the
  host's guests), the MCP tool functions run in "ask first" mode, one model call per change, one proposal read back
  from the database, a sealed plan confirmed by a click, and replies spoken by the device's own voice. Plus three
  eval runs on the real models that changed the design (and the model), and why our own security header blocked
  the microphone.
- [Deploying](docs/deploy.md): the runbook for Vercel + Neon (branch per preview), Google, Resend and GitHub.
- [Backlog](docs/backlog.md): everything not built yet, with the reason and when it fits.
- [Handoff](docs/handoff.md): one-page summary of the state, conventions and gotchas, for picking the work up fresh.

## Credits

MeetReady v1 (Jan–Feb 2024) was built initially:
[SakifAzwad/Meet-Ready](https://github.com/SakifAzwad/Meet-Ready). v2 is a solo rebuild that keeps the idea and
rewrites the code.
