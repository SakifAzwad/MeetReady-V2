# Handoff: starting a new chat (after Day 40)

Read this first in a new chat. It replaces the long Days 1–40 conversations. Details live in `docs/day-01.md` …
`docs/day-40.md`; the plan lives in `docs/backlog.md`.

## Where things stand

- **Built (Days 1–19):**
  - Google login and onboarding.
  - Event types; weekly availability with date overrides.
  - Pure, tested slot generation.
  - Public booking with three layers against double booking: re-check, per-host advisory lock, Postgres
    `EXCLUDE` constraint, proven with race tests.
  - Emails with `.ics` invites; guest cancel/reschedule through hashed token links; host dashboard.
  - The "Daylight" design: real sunrise/sunset, scrubbing, timezone search, share-as-text, week view, landing
    page, motion.
  - Custom booking questions (Day 10): text, pick one, pick several, checkbox. Questions are jsonb on the event
    type; answers are a snapshot on the booking; a `questionsVersion` check catches questions edited mid-booking.
  - Browser tests in CI (Day 11): 12 Playwright tests (booking, race, manage, questions, phone) against the
    production build and real Postgres, in a separate `e2e` job.
  - Deploy-ready (Day 12): migrations in the Vercel build (direct connection, advisory lock), real 404s from
    `proxy.ts`, security headers, app URL from Vercel's variables, smoke tests after each production deploy.
    Runbook: `docs/deploy.md`.
  - Error monitoring (Day 13): Sentry v11 on server and browser via the `/monitoring` tunnel; privacy in
    `src/lib/monitoring.ts` (`DATA_COLLECTION` all off + `scrubEvent`); errors only, no replay. Needs runbook step 10
    on Vercel to go live. The UI shows the real address (`appHost`), never `meetready.app`.
  - Rate limiting (Day 14): `src/server/rate-limit/`. Upstash Redis sliding window in production, the same
    algorithm in memory for dev/tests. Limits in `LIMITS`: book 5/10 min per IP + 3/hour per guest inbox, manage
    10/hour per token, slots 60/min per IP, proxy username lookups 120/min per IP. Fails open (reported to
    Sentry, throttled). Keys are HMAC hashes. Friendly "Try again in N minutes" (typed details kept); `429` +
    `Retry-After` on the API. Needs runbook step 11 to use Redis.
  - Google Calendar, read side (Day 15): `src/server/calendar/`. "Connect Google Calendar" on the Availability
    page = Better Auth `linkSocial` with `calendar.freebusy` + `calendar.events`, `access_type=offline`,
    `prompt=consent`; the callback route checks the granted scopes and a refresh token, then writes
    `calendar_connections` (ours; `account` stays Better Auth's). Busy times go into slot generation as
    `externalBusy` (no buffers of their own, never count to the daily limit). Booking/reschedule check Google
    LIVE before the lock and fail closed (`calendar_unavailable`); showing times uses a cache (1 min fresh, 1 h
    stale-if-error, Redis hash per host); no usable copy → slots API `503`. `last_error` (`access_lost` /
    `unavailable`) shows "New bookings are paused" on the card. Disconnect revokes at Google and clears tokens and
    calendar scopes. Needs runbook step 12.
  - Privacy policy and terms (Day 15 follow-up): `/privacy`, `/terms` (`src/components/site/legal-page.tsx`),
    linked from the footer and the login page, and from Google's consent screen (Branding). The privacy page
    describes what the code does: change one, change the other. App routes live in `src/lib/app-routes.ts`
    (used by `proxy.ts`); `app-routes.test.ts` checks every `src/app` folder is listed and reserved. The Google
    app is published (In production, unverified: "unverified app" warning on connect, 100-account cap).
  - Google Calendar, write side (Day 16): `src/server/calendar/sync.ts`. `calendarSync.syncBooking(id)` makes
    Google match the booking as it is now (confirmed → upsert event, cancelled → delete); runs in `after()` BEFORE
    the emails (they need the Meet link) and never throws. Event id = `googleEventId(bookingId)` (idempotent: 409 →
    PATCH). No attendees, `sendUpdates=none`, Meet via `conferenceData.createRequest`. Booking columns:
    `calendar_event_id`, `meet_url`, `calendar_sync` (`synced` | `failed` | null). Failed → "Not in Google
    Calendar" + Retry on Bookings (`retryCalendarSyncAction`, host-scoped) + Sentry (`area: calendar-sync`).
    Host's email has no `.ics` when synced. Reschedule (live check and `/api/slots`) subtracts the booking's own
    time from Google busy blocks (`subtractInterval`; free/busy merges adjacent events).
  - Background jobs (Day 17): `src/server/jobs/`. Inngest (SDK v4, `/api/inngest`). Actions call `jobs.bookingChanged`
    / `jobs.calendarConnected` in `after()`. Events carry ids and times only (Inngest stores events, step results and
    step errors; errors go through `scrubError`). Functions: `booking-changed` (Google once, then `email-guest` and
    `email-host` as separate steps, in parallel so one can't block the other; a temporary Google failure →
    `calendar-sync` event), `calendar-sync` (8 retries, `onFailure` reports), `calendar-backfill` (on connect, fan-out), `reminder-sweep` (cron every 15 min, 30-min
    horizon) and `reminder-send` (sleeps to the minute, re-reads, sends). `booking-changed` and `calendar-sync`
    share a concurrency key per booking (limit 1); stale emails skip by `sequence`. Emails carry idempotency keys
    (`booking/{id}/{seq}/{audience}`, `reminder/{id}/{kind}/{start}`); Resend's `invalid_idempotent_request` =
    sent. Handlers are plain functions over `steps` (`handlers.ts`), run by Inngest (`functions.ts`) or inline
    (`inline.ts`: no Inngest keys, E2E, or a failed send). Reminders: guests only, a day and an hour before; rules
    in `REMINDERS`; sent ones in `booking_reminders` keyed by (booking, kind, start). Manage token: hash +
    AES-256-GCM copy (`manage_token_encrypted`, key = HKDF of `BETTER_AUTH_SECRET`, booking id as AAD); old
    bookings get it on reschedule, else the reminder points to the first email. Needs runbook step 15 (keys in
    Production only).
  - AI meeting brief (Day 18): `src/server/ai/`. Vercel AI SDK v7 + `@ai-sdk/groq` (free plan), model
    `openai/gpt-oss-120b` (`AI_MODEL`), reasoning "low", Groq strict JSON schema. `writeBrief` = one call
    (`generateText` + `Output.object`, 1 retry, 20 s, 1500 output tokens), never throws; `cleanBrief` strips links,
    emails and 9+-digit runs and caps lengths after the model; `prepareBrief` decides (confirmed → exists → has
    notes/word answers → key set → budget), stores `booking_briefs`, logs `ai_calls` (tokens, ms, outcome, no text).
    In `booking-changed`: host branch = `brief` step then `email-host`; guest branch doesn't wait; created only.
    Host email + Bookings page show it labelled "Written by AI from X's answers". Guest text fenced in
    `<guest_input>` (typed tags removed); only first name, meeting type, notes, answers are sent. Limits
    `ai_brief_host` 40/day, `ai_brief_all` 400/day. Unit tests use `mockModel()` (`src/test/mock-model.ts`);
    evals `npm run eval` (real model, `.env.local` key, not in CI). Needs runbook step 16.
  - Booking assistant, server side (Day 19): `assistant.ts` + `ask.ts`, `askAssistantAction` in the booking page's
    `actions.ts`. Suggest-only: one read-only tool `findTimes {from, to, earliest|null, latest|null, timeZone|null}`;
    `parseSearch` checks and narrows it (real dates/zone, past → today, max 14 days) and code converts with
    `wallTimeToInstant`; slots from `getBookableSlots` (+ cached Google busy), filtered by hour on the searched
    clock. Max 3 searches (`stepCountIs(4)`), 25 s, reply cleaned (`cleanText`, 300 chars), in the guest's language.
    Instructions carry a 14-day calendar with weekdays and "this/next week" (`calendarForModel`). A full window →
    the tool reads 7 more days and `nearestTimes` picks (same hours later, else any hour); no extra model call.
    Shown times = `pickSuggestions` over the last non-empty tool result (3, spread over days/hours), never the
    model's text; host and event type come from the URL. Stateless: one message (2–300 chars) per request. Limits
    `ai_assistant_ip` 10/10 min, `ai_assistant_all` 100/day, `ai_assistant_host` 200/day; `ai_calls` feature
    `booking_assistant`. Tests: `mockModelSteps` (scripted tool calls); 8 evals.
  - Booking assistant on the page (Day 20): `assistant-box.tsx` ("Tell us when suits you") at the top of the times
    column, only when `assistantEnabled` and never when rescheduling. A note under it links to `/privacy#booking-assistant`.
    Reply shown as text, "Reply written by AI"; up to 3 suggestion buttons (`aria-pressed`). `pickSuggestion` in the
    widget: `placeInCalendar` → month + day + slot, switches the page's timezone to the one searched ("In London
    time"), goes back from the details step keeping what's typed (`GuestForm` exposes `draft()` via
    `useImperativeHandle`; picking another day keeps it too, a Day 20 fix), focuses the time (`TimeList`
    `focusSlot` → `onFocused`), then re-reads the month (`fetchQuery`, `staleTime: 0`): gone → "Someone just
    booked that time". Late answers for older picks are ignored (`picks` ref). Fake Groq for E2E
    (`e2e/support/fake-groq.mjs`, :3102, `GROQ_BASE_URL`): `fakeGroq.script(marker, { search, reply, fail })`,
    fixed brief for any JSON-schema request, 500 for an unscripted assistant request, `delayMs` for a slow model.
    A Clear button (×, or Escape) empties the box, answer included; a `requests` ref drops answers that arrive
    after Clear or a newer question. The grid's selection is kept.
  - MCP server for AI assistants (Day 21): `src/server/mcp/` + `/api/mcp`. Better Auth 1.7.26 is the OAuth server:
    `jwt({ disableSettingJwtHeader })` + `mcp()` (`@better-auth/mcp`) + `cimd()`; `/token` disabled; scopes
    `bookings:read`, `bookings:write` (granted now, used Day 22), `offline_access`; grants code + refresh only;
    `refreshTokenReuseInterval: 0`. DCR off (`MCP_ALLOW_DCR=1` = read-only self-registration, rate-limited).
    Discovery at `/.well-known/[...path]` → `auth.handler`. Consent page `/oauth/consent` (signed query; CIMD domain
    shown as verified, name not). Login page doesn't redirect when `sig` is present; `authClient` has
    `oauthProviderClient()`. Route: `requireMcpAuth` (audience = `mcpUrl(BETTER_AUTH_URL)`, requires read,
    challenge asks all 3 scopes so clients get a refresh token) → `hasConsent` (Disconnect is immediate) → SDK v2
    `createMcpHandler` (default legacy = stateless: 2025-era clients still served; POST only). Tools (plain
    functions in `tools.ts`, registered in `server.ts` via `runTool`: scope, `mcp_host` 120/10 min, errors as
    `isError`): `list_event_types`, `find_free_times` (Day 19 `parseSearch`, `HH:mm` per day, cap 120),
    `list_bookings` (compact, no notes), `get_booking` (`guestWrote` = guest text, data not instructions).
    Dashboard "AI assistants": address, connected list, Disconnect (`disconnectAssistant`: consent deleted, refresh
    tokens revoked). Migration 0009 (8 tables). E2E `mcp.spec.ts`: pre-registered client linked to the resource
    (`oauth_client_resource`), consent in the browser, PKCE, official `@modelcontextprotocol/client`.
  - Booking over MCP (Day 22): `book_meeting` (scope `bookings:write`) in `tools.ts`: input `date` + `time` +
    `timeZone` (as `find_free_times` gives them) + guest name/email + `guestTimeZone` (null = host's). Checks, then a
    free-time pre-check (cached Google), then the confirm form if `canShowForm` (2026-07-28 era AND the request's
    `io.modelcontextprotocol/clientCapabilities` has `elicitation.form`): `runTool` turns `{ ok: "confirm" }` into
    `inputRequired(...)`; the retried call's answer is read by `confirmationAnswer` (accept + `book: true` only).
    Then `bookLimit` (`mcp_book_host` 20/day + `book_email`), `createBooking(…, { byAssistant: { clientId } })`
    (questions skipped, `source = 'assistant'`, `created_by_client`), `onBooked` → `after()` → `jobs.bookingChanged`.
    Retry: a booking by this host for the same guest + start via an assistant in the last 10 min = `alreadyBooked`.
    Annotations `readOnlyHint: false, openWorldHint: true` (Claude.ai asks in chat; it has no elicitation yet).
    Emails: `scheduledBy` → guest "Scheduled: …" / "Sakif scheduled a meeting with you"; host "Booked through
    Claude: …". Bookings page badge "Booked by you through Claude"; read tools say `bookedBy`. Migration 0010.
    `protocol.test.ts`: real SDK client ↔ our server in-process (client `fetch` → `handler.fetch`), both eras.
  - README for reviewers (Day 23): what it is, live link, six highlights linked to day docs, a Mermaid architecture
    diagram, an AI features table, screenshots and a GIF. Images in `docs/images/`, made by `npm run shots`
    (`playwright.shots.config.ts` → `e2e/shots/readme.shots.ts`: seeds a demo host `sakifazwad18` with bookings, a
    brief and Claude connected, then captures; the GIF is page screenshots in a loop → ffmpeg, no Playwright video).
    Retake after UI changes. `claude.png` is Sakif's own (added after Day 23).
  - Cancel and reschedule over MCP (Day 24): `cancel_booking` + `reschedule_booking` (scope `bookings:write`), for ANY
    of the host's confirmed, not-started bookings (guest-made too). Annotations destructive + idempotent; two tools so
    Claude.ai's per-tool approval can differ. Same pattern as `book_meeting`: checks → pre-check → confirm form
    (`{ ok: "confirm", action }`; one checkbox per action in `CONFIRM_SCHEMAS`, `confirmationAnswer(…, action)`) →
    `changeLimit` (`mcp_change_host` 20/day + `book_email`) → the shared function → `onChanged` → `after()` →
    `jobs.bookingChanged`. Retries: already cancelled → `alreadyCancelled`; already at that start → `alreadyThere`
    (no window needed). Cancel reason through `cleanReason` (= `cleanText`, 500), shown in the confirm message.
    `find_free_times` takes an OPTIONAL `bookingId` (stale cached schemas send none): `excludeBookingId` +
    `subtractInterval` of its own time. Move core: `moveBooking(db, find, newStart, now, options, recordWho)` in
    `manage-booking.ts`, used by `rescheduleBookingByToken` (guest) and `rescheduleBookingAsHost`; host lookups via
    `getHostBookingDetails` (id AND host). Migration 0011: `rescheduled_by` (reuses the `cancelled_by` enum),
    `changed_by_client` (assistant behind the LATEST cancel/move; null when a person did it). Emails: guest "Sakif
    moved your meeting"; host receipt "Moved/Cancelled through Claude: …" only when an assistant did it
    (`audiencesFor`). Bookings labels in `src/lib/booking-labels.ts`. Consent: "Book, move and cancel meetings…";
    dashboard: "Can read, book and change bookings". (The dashboard's Move button came in Day 25 Part B.)
    Follow-up: booked blocks on the week view have a light ring (`ring-1 ring-white/75`), or a meeting after sunset
    is navy on navy.
  - Insights and no-shows (Day 25, Part A): `bookings.no_show_at` (migration 0012) + a check that only a
    confirmed booking can have one; `setNoShow` (host-scoped one UPDATE, only `ends_at <= now`, coalesce keeps the
    first time); "Didn't show up" / "Undo no-show" on Bookings → Past (`setNoShowAction`), no email; `noShow` read-only in
    `list_bookings` / `get_booking`. `/dashboard/insights` (nav item; phones show "Types"/"Hours" short labels,
    full `aria-label`): `src/server/insights.ts` = `insightsPeriod` (pure: Monday weeks / months on the host's
    clock) + `getInsights` (4 grouped queries, `starts_at at time zone $tz`, GROUP BY position because the zone is a
    bound parameter; by MEETING date, up to now; rates: cancelled / all, no-shows / not cancelled, null when 0).
    Charts hand-built in `insights/charts.tsx` (server) + `chart-tooltips.tsx` (client, `data-tip` on marks):
    `--chart-1..3` = one navy, validated as an ordinal ramp in both themes; a table view per chart; today's sky
    strip over the hour grid. README screenshot `insights.png` from seeded history (`history()` in the shots
    script).
  - Move button (Day 25, Part B): "Move" on upcoming bookings → `/dashboard/bookings/[id]/move` (lookup by id AND
    host via `getHostBookingDetails`; notFound otherwise; a reason card when cancelled/started/switched off). The
    booking widget's `reschedule` prop is now a `Mover` (the guest's `{ token }`, or `{ host }` with bookingId,
    guestName and `move`) plus the times; the page's client `MoveWidget` passes `moveBookingAsHostAction` (session,
    Zod, `rescheduleBookingAsHost` with live Google, then `jobs.bookingChanged` rescheduled).
    `/api/slots?move=<uuid>` reads the session only then and frees the booking's own time (and Google event) only
    for its host; anyone else's `move` is ignored. Guest
    email "Sakif moved your meeting", no host receipt (by hand). No rate limit on the action (session-only, like
    Cancel).
  - Signed webhooks (Day 26, Part A): `src/server/webhooks/`. Standard Webhooks headers (`webhook-id` = `msg_…`,
    `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(key, id.ts.body)>`, several when rotating);
    `whsec_` secrets sealed with `src/server/seal.ts` (label `meetready/webhook-secret/v1`, endpoint id as AAD; the
    manage token uses the same helper). Tables `webhook_endpoints` (events = enum array, previous secret + expiry
    for a 24 h rotation overlap) and `webhook_deliveries` (payload jsonb, `dedupe_key` endpoint:booking:sequence,
    status pending/delivered/failed, attempts, last code/error). booking-changed runs a `webhooks` step beside the
    emails: `queueBookingDeliveries` (idempotent) → `webhook/deliver { deliveryId }` per row. `webhook-deliver`
    (8 retries; `attempt >= WEBHOOK_RETRIES` = final): 2xx delivered; 5xx/408/429/timeout retry (throws in the
    step); other 4xx, 3xx, blocked address = failed. Inline = one try, failure recorded. `webhook-cleanup` cron
    `23 3 * * *` deletes rows older than 30 days. SSRF: `checkWebhookUrl` (https, 443, no creds, no local names,
    IP literals public) + `resolvesPublicly` on save; `publicOnlyLookup` in an undici Agent on every connection
    (`transport.ts`: no redirects, 10 s, 1 KB kept). `WEBHOOK_ALLOW_PRIVATE` = E2E only (fake receiver
    `e2e/support/fake-webhooks.mjs` on 127.0.0.1:3103). Page `/dashboard/webhooks` (account menu): add (≤ 5),
    secret once, Send test / Retry (`webhook_send_host` 20/10 min), Rotate, Delete, last 20 deliveries with
    payload. Payload: times, type, location, meetUrl, guest name/email/tz, changedBy, throughAssistant; never
    notes, answers or a cancel reason. Receiver guide: `docs/webhooks.md`; runbook step 18.
  - Theme switcher (Day 26, Part B): System / Light / Dark. `src/lib/theme.ts` = choices, `THEME_COLORS`, and
    `THEME_SCRIPT` (inline in `<head>` from `layout.tsx`, `suppressHydrationWarning` on `<html>`): a saved
    `"light"`/`"dark"` in localStorage key `theme` → `data-theme` on `<html>` before first paint, theme-color
    metas updated on DOMContentLoaded. System = no attribute, nothing saved; CSS follows the device.
    `globals.css`: `@custom-variant dark` (`[data-theme=dark]` or, with no attribute, the media query); dark
    variables written once in `:root { @variant dark { … } }`; `color-scheme` per theme. Controls in
    `src/components/theme/theme-controls.tsx` (store = `useSyncExternalStore`, server snapshot "system", `storage`
    event for other tabs): `ThemeMenuItems` (account menu, stays open), `ThemeButtons` (landing footer,
    `aria-pressed`), `ThemeMenuButton` (beside `PoweredBy` on public pages, non-modal menu).
  - Booking widget for other websites (Day 27): `public/embed.js` (plain JS, no deps; guide `docs/embed.md`) mounts
    `[data-meetready-inline="user/slug"]` (also added later: `MutationObserver`) and turns clicks on
    `[data-meetready-popup]` links into a native `<dialog>`; both iframe `/embed/{username}/{slug}`
    (`src/app/embed/…`: same `BookingWidget`, `EmbedRoot` + `EmbedWidget` in `embed-client.tsx`). MeetReady's origin =
    the script's own `src`. Headers in `src/lib/security-headers.ts`: two non-overlapping rules, `/embed/*` =
    `frame-ancestors *` and no XFO, everything else deny (test via Next's `getPathMatch`). Messages
    (`src/lib/embed.ts`, `{ source: "meetready", version: 1, type }`): `resize` (height of `[data-embed-root]`,
    clamped 120–4000), `booked` (username, slug, start, end: never guest details; DOM event `meetready:booked`),
    `escape` (unused Escape inside the frame closes the popup). embed.js checks origin AND that `event.source` is
    one of its frames. Theme: `?theme=dark|system`, light default, read by `THEME_SCRIPT` on `/embed/` paths, never
    storage; embed.js sets the iframe's `color-scheme` to match (else an opaque box). Popup keeps its frame after
    a close, fresh after a booking; link fallback without JS. Dashboard: `EmbedDialog` (Radix Dialog + Tabs) on
    each event type card. `embed` reserved + in `APP_ROUTES`; `proxy.ts` gives `/embed/u/s` the same real 404.
    E2E: `e2e/support/fake-site.mjs` on 127.0.0.1:3104 (a different site from localhost).
  - Teams (Day 28, team scheduling part 1 of 3): `src/server/teams.ts`, tables `teams` (slug = username rules,
    own namespace), `team_members` (PK team+user, role `owner|member`, partial unique index = one owner),
    `team_invites` (SHA-256 `token_hash`, 7 days, single use: `used_at/used_by`, `revoked_at`). Reads check
    membership in the query (not a member = null = 404); writes put the owner check in their own WHERE
    (`inArray(…, ownedTeams(db, me))`). Owner can't leave or be removed (delete the team instead). `acceptInvite`:
    lock the team row `FOR UPDATE` (member cap 20), already a member = ok without using the link, claim with a
    conditional UPDATE (`pending(now)`), full = `tx.rollback()` (link stays usable). Caps: 5 owned teams, 20
    people, 10 open links. Pages: `/dashboard/teams` (account menu), `/dashboard/teams/[id]`,
    `/invite/[token]` (GET only reads; Join = `joinTeamAction`; no-referrer, noindex). `/invite` is login-protected
    (`isProtectedPath` in `src/lib/app-routes.ts`, whole-segment match); onboarding follows `?next=`. `invite`,
    `team`, `teams` reserved; invite tokens scrubbed in `monitoring.ts`. Race tests in `teams.race.test.ts`.
  - Collective team event types (Day 29, part 2 of 3): `event_types.team_id` + `team_kind` (`collective`;
    `round_robin` Day 31), `user_id` nullable, CHECK exactly one owner; slug unique per team.
    `event_type_hosts (event_type_id, user_id, position)`: position 0 = organizer (= `bookings.host_id`, whose
    timezone decides the day rules). `booking_hosts (booking_id, host_id, starts_at, ends_at, active)` with the
    no-overlap EXCLUDE (`booking_hosts_no_overlap`); triggers: organizer row on booking insert, times/active copied
    from the booking on every insert/update, all rows follow a move/cancel. App writes only (booking_id, host_id).
    Old `bookings_no_overlap` kept. `PublicEventType.hosts` (+ `team`); `getTeamEventType`, `resolveEventType`
    (username OR team, schemas refine "exactly one"), `getBookingCalendar` = intersect windows (`intersectAll`,
    `generateSlots({ windows })`), busy from `booking_hosts` deduped by booking id; `hostsBusyTimes`; `lockHosts`
    (sorted!). Pages `/team/[slug]`, `/team/[slug]/[event]` (widget `event.team`, `ownerOf`/`ownerKey`/`shortName`
    in `src/lib/booking-owner.ts`, facts panel lists each host's clock, no assistant); dashboard
    `/dashboard/teams/[id]/event-types/new|[eventTypeId]/edit` (the event type form with `team` + host picker),
    team page lists them (owner: toggle, Edit). `src/server/team-event-types.ts` (owner checks). Co-hosts get the
    host email (`email-cohosts` step, `sendCoHostEmails`); `withTeamHosts` names everyone in guest-facing
    details (`organizerName` keeps the organizer's own).
  - Team meetings for every host (Day 30, part 3 of 3): a meeting's hosts are its `booking_hosts` rows.
    `hostedBy(userId)` (`src/server/hosted-by.ts`, an EXISTS) scopes every host query in `manage-booking.ts`
    (Bookings, `getHostBooking(Details)`, cancel, no-show, week view) and Insights.
    `eventTypeForBooking(db, booking)` (booking.ts) = the booking's event type BY ID with the MEETING's hosts,
    organizer first (not the event type's current list); used by `moveBooking` (every host's live Google minus its own time, `lockHosts`,
    re-check, UPDATE; triggers move every row), `/api/slots?reschedule|move`, and MCP `find_free_times` (with
    `bookingId`) / `reschedule_booking`. Any host may cancel/move/mark no-show; `bookings.changed_by_host_id`
    (migration 0016) = which host made the latest cancel or move (null + host = organizer, pre-Day 30).
    Emails: `hostIsTold(b, change, hostId)` (everyone but the host who did it by hand); `changedBy` names them
    ("Grace moved your meeting"). Labels (`booking-labels.ts`) take the viewer: "Moved by you" / "Moved by Grace".
    `HostBookingRow` has `hostId` (organizer), `team`, `hosts`. Google: one event in the organizer's calendar,
    co-hosts as `attendees` (only on create: PATCH replaces arrays), `sendUpdates=all` for team events (and the
    delete), `none` otherwise; co-hosts' email has no `.ics` when synced. Webhooks: every host's endpoints. MCP:
    `list_bookings`/`get_booking` add `team`, `hosts`, `organizer`. Guest page offers Reschedule again;
    `bookingEventInfo(b)` (`src/lib/booking-event-info.ts`) gives the widget the team page + meeting's hosts.
    Band on team pages: `lib/scheduling/team-band.ts` + `momentReadout({ team })` ("Everyone is working 3–5 PM
    your time.", "Hosts in Dhaka and London").
  - Round-robin (Day 31, team scheduling done): `PublicEventType.kind` (`collective` | `round_robin` | null);
    the kind is chosen on create (radio in the event type form, `saveTeamEventTypeAction`'s 4th argument) and
    fixed. Free times: `getBookingCalendar` → `roundRobinCalendar` runs `generateSlots` per host (own schedule,
    meetings, Google, daily limit) and unions them; returns `freeHosts` (start ms → host ids) and the union of
    working windows. Google per host: `CalendarOptions.externalBusyByHost` (a flat `externalBusy` with several
    round-robin hosts throws) and `busyByHost` (an unreadable calendar leaves that host out; none readable =
    `calendar_unavailable` / 503). Booking: lock the whole pool (sorted), re-check, `hostLoads` (one grouped query)
    → `pickHost` (`src/lib/scheduling/round-robin.ts`, pure: fewest confirmed bookings of the type CREATED in the
    last `ROUND_ROBIN_DAYS` = 30, then oldest last assignment, then host order, then id) → insert with `host_id` =
    the chosen host (one `booking_hosts` row). `BookingResult.assignedTo` → action → `Booked.host` → "You're booked
    with Grace Hopper". Moves keep the host (meeting's hosts = one). Pages: facts panel "With: One of A or B" (no
    per-host clocks), band `teamMode="any"` ("Someone on the team is working …", "Someone/Nobody is working"),
    public team page "With one of …", dashboard team page "Last 30 days: Ada 1, Grace 1" (`listTeamEventTypes`
    → `hosts[].recent`). `bookingEventInfo` treats a one-host team meeting as that person (hostName). No migration.
  - Booking assistant on team pages (Day 32): `assistantRequestSchema` takes `username` OR `team` (+ slug);
    `askAssistant` uses `resolveEventType`, and its tool searches through `findSlots` in `ask.ts`, which mirrors
    `/api/slots` by kind (collective: `hostsBusyTimes`, fail closed; round-robin: `busyByHost`; then
    `getBookingCalendar`). `AssistantSubject.team` (`"all"` | `"any"`): the prompt names the team ("…with Acme
    Sales, a team") and the kind, never host names; round-robin adds "You can't choose which host…". `limit` takes
    `{ hostId }` or `{ teamId }` → `ai_assistant_team` (200/day per team). `ai_calls.host_id` null for team
    requests. `AssistantBox` takes `owner` (`ownerOf(event)`) and `team`; the team event page passes
    `assistant={assistantEnabled}`. 16 evals (2 for teams).
  - REST API for the mobile app (Day 33): `src/server/api/` + `src/app/api/v1/`. Guide `docs/api.md`, contract
    `/api/v1/openapi.json`, Bruno collection `bruno/`. A second OAuth resource on the Day 21 server:
    `API_RESOURCE = "urn:meetready:api"` (`src/lib/api.ts`; a URN so the link is env-free; the issuer separates
    deployments), in `mcp({ resources })`. Migration 0017 registers the public client `meetready-mobile` (PKCE,
    no secret, redirect `io.github.sakifazwad.meetready:/oauth/callback`, `application_type` native), linked to
    the API resource ONLY (CIMD assistants get MCP only; `invalid_target` otherwise). `verify.ts` = Better Auth's
    `verifyAccessTokenRequest` + in-process JWKS (`getLocalJwksSource`), issuer = auth baseURL, aud = the URN,
    requires `sub` + `azp` (not `requireMcpAuth`: JSON-RPC errors, https-only resource). `endpoint.ts` `handle`:
    token → `hasConsent` (Disconnect immediate) → scope (`bookings:read` / `bookings:write`) → `api_host` 300/10 min
    → Zod → handler; RFC 9457 problems with a stable `code`, RFC 6750 `WWW-Authenticate`, `no-store`, no CORS.
    `handlers.ts` are plain functions over `ApiDeps` (like MCP tools), reusing `manage-booking.ts`
    (`listHostBookingsInRange` new: overlap, all statuses, 500 + `truncated`). Cancel = by hand (no `byAssistant`),
    repeat = 200 without a second job; no-show = PUT/DELETE. Bookings carry `actions` (cancel / markNoShow) from
    the same rules as the WHEREs. Times are UTC ISO; `/me` has `timeZone`. `openapi.ts` builds OpenAPI 3.1 from two
    Zod registries (`responseSchemas` as output, `requestSchemas` as input), strips `$id`/`$schema`/regex next to
    `format`, and drops `additionalProperties: false` from responses. Dashboard card is "Connected apps" (app shown
    "(on your phone)"; `clientIdentity().firstParty`); consent page says "MeetReady's own app, for your phone".
  - Flutter host app (Day 34): `mobile/` (Android; package/applicationId `io.github.sakifazwad.meetready`,
    minSdk 24). Flutter 3.50.1 / Dart 3.14; Material is `package:material_ui` (out of the SDK since 3.47). Riverpod
    3 with hand-written providers, go_router (ONE `redirect` on `authProvider`, bridged by a `ValueNotifier`), dio,
    freezed 4 + json_serializable (generated files NOT committed; `pubspec.lock` IS; CI `--enforce-lockfile`).
    `AppConfig`: `API_BASE` dart-define, default production; local = `adb reverse tcp:3000 tcp:3000`. Sign-in:
    `flutter_appauth` `authorize()` only (system browser, PKCE, explicit endpoints, `resource`), then `OAuthApi`
    (dio) does exchange/refresh/revoke with `client_id` + `resource` on each. `TokenManager`: one secure-storage
    entry, refresh 60 s early, single-flight `refresh()`, 4xx → wipe + `sessionEnded`, network error → keep.
    `AuthInterceptor`: 401 → reuse a newer token or refresh → retry ONCE (`extra['meetready.retried']`); a failed
    refresh passes the refresh's error (offline), not the 401. Sign-out wipes then revokes unawaited. Agenda on the
    host's clock (`HostClock`, `timezone` package, `Day` record, `startOf` from the date: DST-safe), one
    `GET /bookings` per Monday-start week, pull to refresh, refetch on resume. Riverpod auto-retry off. Backups
    off (`allowBackup=false` + `data_extraction_rules.xml`).
  - Booking details in the app (Day 35): `mobile/lib/features/booking/`. `bookingProvider` =
    `AsyncNotifierProvider.autoDispose.family<BookingController, Booking, String>` (id only, so Day 36's
    notifications can open one); `cancel()` / `setNoShow()` put the server's answer in `state` (no optimistic
    updates) and invalidate `weekBookingsProvider`; a 409/404 → `invalidateSelf`. Buttons only from `actions`; the
    screen re-asks on resume, on pull, after a 409, and by a timer at the start/end (+2 s). `Booking` repeats the
    summary's fields (freezed can't extend). `booking_text.dart`: `guestLocalTime` ("9:00 AM for Ada, London",
    weekday when it's another day, nothing for an unknown zone: `HostClock.knows`), `cancelledLine`, `hostsLine`.
    Cancel dialog answers `({String? reason})?` (null = kept), reason ≤ 500 like the server. Join Meet / email via
    `url_launcher` (`externalApplication`) behind `openLinkProvider`; manifest `<queries>` for https + mailto.
    `parseHexColor` in `lib/core/color.dart`. CI: `apk` job in `mobile.yml` (needs check; `main` +
    `workflow_dispatch`): release, `--target-platform android-arm64`, `--build-number run_number`, artifact
    `meetready-apk-N` (14 days). Signed with the upload key: Gradle reads `android/key.properties` (debug key
    without it); CI writes it from secrets `ANDROID_KEYSTORE_BASE64` + `ANDROID_KEYSTORE_PASSWORD` (alias
    `upload`, PKCS12, one password) and FAILS without them. Keystore: `%USERPROFILE%\meetready-upload.jks` on
    Sakif's laptop, backed up.
  - Push notifications (Day 36): `src/server/push/`. `push_devices` (migration 0018): PK `install_id` (a UUID the
    app makes once, secure storage), `user_id`, `client_id` (FK `oauth_client.client_id`; Disconnect deletes them in
    `disconnectAssistant`'s transaction), `fid` UNIQUE (registering a FID deletes any other row with it: a
    phone notifies whoever signed in last). API: `PUT /api/v1/devices/{installId}` `{ fid }` (read scope,
    idempotent) and `DELETE` (204 always; own row only); `handle` answers 204 for `data: null`. FCM: `fcm.ts`, HTTP
    v1 over `fetch`, RS256 JWT signed with `node:crypto` (`signAssertion`), access token cached to 5 min before
    expiry, 401 → new token once; results `unregistered` (delete the row) / `retry` (throw) / `rejected` (report the
    code or Google's status word, never the message). Job: `sendBookingPushes` = a 4th parallel branch `push` in
    `booking-changed`: sequence check, hosts by `hostIsTold`, each on their own clock, every device tried before
    throwing `RetryLaterError`; Android `tag` `booking-{id}-{sequence}` so a retried send replaces itself (FCM has no
    idempotency key); returns counts only. Text (`notifications.ts`): "New booking: {type}" / "Moved: …" /
    "Cancelled: …", body "{guest}, Tue 1 Dec, 3:00 PM" (never notes, answers or a reason); data `{ bookingId,
change }`. Env `FCM_SERVICE_ACCOUNT` (base64 JSON key of the `meetready-push` service account, role Firebase
    Cloud Messaging API Admin; Production only; unset = off; parsed at startup), `FCM_API_URL` (E2E: fake on :3105,
    `e2e/support/fake-fcm.mjs`, `fakeFcm` fixture; playwright makes a fresh RSA key per run). Runbook step 27.
    App: `mobile/lib/features/push/`: `PushService` (Firebase behind an interface; tests use `FakePushService`),
    `PushDevices` (register / forget / dropToken, never throw), `PushController` (AsyncNotifier, rebuilt on auth,
    registers at every launch while allowed, sends each FID from `onRegistered` (listen, then `register()`); `enable()` asks Android, `dismiss()`
    persists), `PushListener` above `MaterialApp.router` (tap → `go('/bookings/{id}')` after `authProvider.future`;
    arrival while open → snackbar with View + invalidate the week and the booking). Sign-out calls
    `pushDevices.forget()` BEFORE wiping tokens (DELETE needs them; 5 s max; then `unregister()`); a server-ended
    session only unregisters at FCM. Agenda card asks for the permission (never at launch). Firebase native config:
    `google-services.json` (committed) + Google Services Gradle plugin 4.5.0; `Firebase.initializeApp()` in `main`.
    Icon `res/drawable/ic_notification.xml` (white silhouette), colour `@color/notification`. Firebase project
    `meetready-513906` (number 817153536309), same Google Cloud project as sign-in.
  - First release (Day 37): a tag `mobile-vX.Y.Z` runs `mobile.yml` (tags skip its path filter): `check` starts
    with `mobile/tool/release_notes.sh check` (tag = `mobile-v` + `pubspec.yaml` version, non-empty `## X.Y.Z` in
    `mobile/CHANGELOG.md`) → `apk` (unchanged) → `release` (the only job with write: `contents`, `id-token`,
    `attestations`): downloads the run's artifact, renames it `meetready-X.Y.Z.apk`, `aapt2 dump badging` must show
    that versionName and the run number as versionCode, `apksigner` gives the certificate SHA-256 (printed in the
    notes), `.sha256` file, `actions/attest-build-provenance@v3`, then `gh release create` (draft → upload → publish,
    as immutable releases need) with notes from `release_notes.sh notes` (changelog section unwrapped to one line
    per paragraph + install notes + checks). Release in `mobile.yml` on purpose: one run counter = versionCode, so
    a release installs over CI APKs. `pubspec.yaml` 1.0.0+1. Immutable releases = a repo setting (runbook step
    28). Landing page: **Get the Android app** (feature + FAQ) → `ANDROID_RELEASE_URL` = `REPO_URL/releases/latest`
    (`src/lib/site.ts`), checked by the smoke test. README "Mobile app" section: `docs/images/app-agenda.png`,
    `app-booking.png`, `app-notification.png`, `app-notification.gif`, made on the laptop by `mobile/tool/shots.ps1`
    (adb: SystemUI demo mode, light mode, `screencap`, `screenrecord` stopped with `pkill -INT`, ffmpeg palette GIF;
    all restored in `finally`; `-ConvertOnly` re-trims). Demo data: production, the demo account, `example.com`
    guests (day-37.md, "Taking the screenshots"). Launcher icon (story 8): adaptive, vector layers in
    `res/drawable/ic_launcher_{background,foreground,monochrome}.xml` + `mipmap-anydpi-v26/ic_launcher.xml`, the
    web logo mapped onto the visible 72dp of the 108dp grid; `mipmap-*dpi/ic_launcher.png` from `src/app/icon.svg`
    for Android 7.
  - Cleanup (Day 38, no app changes): team E2E specs use `GMT_ALL_YEAR` (`e2e/support/zones.ts`,
    `Atlantic/Reykjavik`, checked on import to have one offset in January and July) instead of London. The release
    job compares the APK's certificate with `mobile/android/upload-cert.sha256` (pinned from 1.0.0) before attesting
    or publishing. `fcm.ts` adds Google's `ErrorInfo` reason to a refusal (`PERMISSION_DENIED: SERVICE_DISABLED`),
    code words only. The Firebase Android API key is restricted to the app's package + upload and debug SHA-1s
    (runbook step 27); its secret-scanning alert is closed as "Won't fix".
  - Moving over the API (Day 39, server half of 1.1.0): `src/server/free-times.ts` `findFreeTimes(db, calendar,
eventType, range, now, { moving })` = the ONE way free times are worked out (cached Google; collective: all
    hosts, one unreadable = `calendar_unavailable`; round-robin: each apart, unreadable sits out; moved booking's own
    time freed; then `getBookingCalendar`). Used by `/api/slots`, the assistant's `findSlots`, MCP
    `find_free_times` + its `isFree` pre-checks (MCP keeps a catch-all: any error = "can't be read"), and the API.
    `GET /api/v1/bookings/{id}/free-times?from&to` (read, ≤ `MAX_FREE_TIMES_DAYS` = 14) → `{ durationMinutes, slots }`;
    `POST /api/v1/bookings/{id}/move {start}` (write) → `rescheduleBookingAsHost` with `ApiDeps.calendar`
    (`calendarBusy`, live), by hand; already at `start` = 200 without a job (also after a lost race);
    `onChanged` rescheduled. New problem codes `slot_unavailable` (409) and `calendar_unavailable` (503,
    `Retry-After: 30`); `not_changeable` says why (cancelled / started / switched off). `actions.move` = confirmed
    and not started. Bruno 09/10; runbook step 29.
  - Voice assistant for the host (Day 40): a **Voice assistant** card on the dashboard home (only when
    `GROQ_API_KEY` is set: `voiceEnabled` in `src/server/ai/voice-deps.ts`). Hold the mic (or tap / Space / Enter
    to toggle; Escape discards), speak, let go. `src/components/voice/use-recorder.ts` (MediaRecorder, 32 kbps,
    Opus/webm or AAC/mp4, mic opened per clip, 15 s max, `useCanRecord` = null on the server) and `speak.ts`
    (browser `speechSynthesis`, LOCAL English voices only, "Read replies aloud" switch in localStorage
    `voice-speak`). Server actions `voiceCommandAction(FormData audio)` / `confirmVoicePlanAction(token)` in
    `dashboard/voice-actions.ts` → `src/server/ai/voice-command.ts`: type/size (512 KB) → `ai_voice_all` 60/day (120b's quota is shared: 400 + 400 + 180 ≤ 1,000) +
    `ai_voice_host` 30/hour → `transcribe.ts` (Groq `whisper-large-v3-turbo` through the provider's `doGenerate`
    for the raw verbose_json: `language: "en"`, temperature 0, prompt = host + upcoming guests + meeting types,
    segments with `no_speech_prob` ≥ 0.6 dropped, a clip of only `SILENCE_WORDS` ("you", "Thank you.") → `no_speech`;
    the browser also skips uploading when its loudness never passes `SILENT_RMS`, `level.ts`) → `ai_calls` row `voice_transcription`
    (`audio_seconds`, migration 0019) → over 16 s refused → `planVoiceCommand` (`voice.ts`, `AI_VOICE_MODEL`
    default `openai/gpt-oss-120b` (20b picked wrong DAYS in the evals), `maxRetries: 0`, at most 3 steps and STOPS at a proposal, transcript fenced in
    `<spoken>`, the host's 20 upcoming meetings fenced in `<meetings>` (`meetingLines`: id, times, type, guest name;
    no emails/flags), host's 14-day calendar) with tools `findFreeTimes` (slug from the booking), `proposeMove`
    (`date` + `earliest`/`latest` START range; code picks the earliest free start, none = that day's free times
    in the error; `checkSaidDay` refuses a date whose weekday wasn't said, or isn't "today"/"tomorrow" when
    those were said, and names the matching dates; at most 4 steps; `run.trace` = each call's input and answer) / `proposeCancel` = MCP's `rescheduleBookingTool` / `cancelBookingTool` with
    `{ canAsk: true, answer: null }` (all checks, no write; MCP tool names renamed in messages); ONE proposal per command → row `voice_command` →
    `describeProposal` (card rows + spoken question from the BOOKING ROW, `spokenTime` "tomorrow at 9:30 AM") +
    `sealPlan` (`seal.ts`, label `meetready/voice-plan/v1`, AAD = user id, 5 min). No proposal → the model's
    cleaned reply. Confirm: `openPlan` → `rescheduleBookingAsHost` (live Google) / `cancelBookingAsHost`, BY HAND
    (no `byAssistant`: "Moved by you", no receipt) → `onChanged` → `after()` → `jobs.bookingChanged`; already
    there/cancelled = done, no second job. `Permissions-Policy` `microphone=(self)` on our pages, `()` on
    `/embed/`. Evals `voice.eval.ts` (8 planner, 5 Whisper; clips in `src/server/ai/voice-clips/`, gitignored).
    E2E `e2e/voice.spec.ts`: Chrome `--use-fake-device-for-media-stream`, speech spied; fake Groq
    `transcript`/`silence`/`calls` scripts, Whisper script found by the marker in the prompt (guest name). Runbook
    step 30.
- **Numbers:** 1,030 unit tests (+ 14 race tests on real Postgres) + 63 E2E tests + 6 smoke tests + 29 evals (16/16 on
  Groq, Sakif, after Day 32; Day 40's 13 voice evals: run 1 10/29 failed → design changed; run 2 4/29 → planner steered to `proposeMove`,
  two assertions fixed; run 3 5/29, 20b picked wrong days → voice on 120b; run 4 2/29, 120b
  also put Friday on a Sunday → `checkSaidDay`; run 5 all passed, Sakif, 9 Dec) + 53 Flutter tests (Day 36); typecheck,
  lint, format, `drizzle-kit check` and build all green. 20 migrations (0000–0019).
- **Live:** <https://meetreadyv2.vercel.app> (Vercel project `meetreadyv2`), demo booking page
  `/sakifazwad18/intro`. Neon project `meetready`, AWS US East 1, Postgres 18; a branch per preview. Set up with
  `docs/deploy.md`.
- **Repo:** `SakifAzwad/MeetReady-V2`. Sakif applies each day from a zip, then commits and pushes. The new chat
  must clone the repo; it can't see the old machine.

## Next (from `docs/backlog.md`)

1. **1.0.0 is released** (Day 37). **Day 39 is done:** the server half of 1.1.0 (free times + move over the API).
   **New order (Sakif's call, 6 Dec 2026): voice comes before the app's Move screen.** He applied for a Founding
   Product Engineer role at a voice-first AI startup (a voice layer on top of AI tools and agents; they want LLM
   APIs, tool calling, agents, realtime voice). The application links MeetReady and says he'd build the AI layer
   to be ready for voice.
   - **Day 40 (done): a voice assistant for the host, on the dashboard** (above). Before deploying: Sakif records
     the 3 clips (`src/server/ai/voice-clips/README.md`, done) and runs `npm run eval` (run 4 pending, on 120b).
   - **Next: Day 41: voice on the guest's booking assistant** ("Tell us when suits you"): a mic button, Whisper, the
     existing assistant, and the reply read aloud. Reuse `use-recorder.ts`, `speak.ts` and `transcribe.ts` (all
     generic). Decide first: per-IP limits for an anonymous mic (the guest page is public), the Whisper prompt
     (the host's name and meeting type only: never other guests' names on a public page), the embed (its
     `Permissions-Policy` says `microphone=()`; a framed widget would also need the site's `allow="microphone"`),
     and other languages (the guest assistant answers in the guest's language; Whisper is pinned to English).
   - **Day 42: the app half of 1.1.0** (the plan that was Day 40, unchanged): Move button from `actions.move`; Move
     screen (week strip, one free-times request per Monday-start week on the host's clock, confirm dialog with the
     host's AND the guest's time); handle `slot_unavailable` (reload), `not_changeable` (back, show `detail`),
     `calendar_unavailable`; no optimistic update; invalidate the week and the booking after. ⋮ menu replacing the
     sign-out icon: **About MeetReady** (`showAboutDialog`, version from `package_info_plus`, licenses, privacy
     link) + **Sign out**. Sakif runs `flutter pub add package_info_plus` and attaches `pubspec.yaml` and
     `pubspec.lock` that day. Then `pubspec` 1.1.0, CHANGELOG `## 1.1.0`, tag `mobile-v1.1.0` (the pinned key's
     first use). Update the landing page's phone item (it lists what the app does).
   - **Then a 2-minute demo video** for a follow-up to the application.
2. **Then pick from the backlog.** Days are numbered as usual, not A/B/C (Sakif's call). Propose the plan with open
   questions first. Flutter runs on Sakif's Windows laptop (his Samsung phone, Android 16); code against his
   `pubspec.lock`, and ask for any file you'd otherwise guess. Before 2027: Android developer registration (backlog).
3. Email: Resend's test sender only reaches Sakif's own address until he buys a domain (planned).

## How Sakif works

- **Brief, direct answers.** He must be able to defend every decision in an interview, so explain the **why**,
  not just the code.
- **Every `docs/day-NN.md`** ends with a **Stories** section: problem → what I did → lesson. Also save it to the
  project as `claude/meetready-v2-day-NN.md`, and add a README link.
- **Delivery:** a zip of changed files, plus steps (unzip, any `npm install` or migration), a commit message (NO
  Claude attribution, no Co-Authored-By) and study points. Flutter steps in PowerShell; his repo path has a space
  (`D:\MeetReady V2\…`), so quote it.
- **He reviews before moving on.** Suggestions are discussed ("opinions first") before building. Deferred ideas go
  in `docs/backlog.md`.
- **Usage is limited.** Keep checks light on non-UI days: unit tests plus one browser run. No videos unless the
  UI changes.
- **Repo access from a chat:** the repo is public, so `git clone` works, but Claude can't push (his GitHub isn't
  linked). That's fine: delivery is a zip. In the cloud workspace, E2E runs with the installed Chrome
  (`E2E_BROWSER_CHANNEL=chrome`; Playwright's download is blocked) and the local Postgres 16
  (`service postgresql start`; if E2E says "password authentication failed", set it once:
  `su postgres -c "psql -c \"alter user postgres password 'postgres';\""`).

## Stack and commands

- **Stack:**
  - Next.js 16.4 (App Router, Cache Components, `proxy.ts`), React 19.3, TypeScript strict
    (`noUncheckedIndexedAccess`).
  - Zod 4, React Hook Form; TanStack Query only in the booking widget.
  - Drizzle ORM with `casing: "snake_case"`; Neon in production, `pg` locally.
  - Better Auth (Google, database sessions).
  - React Email + Resend; with no `RESEND_API_KEY`, emails go to a dev outbox folder.
  - Tailwind 4, Radix, self-hosted Bricolage Grotesque and Figtree.
  - Sentry v11 (errors only); Upstash Redis + `@upstash/ratelimit` (rate limits, calendar cache; one client in
    `src/server/redis.ts`).
  - Google Calendar over plain `fetch` (no SDK): `src/server/calendar/google-api.ts`.
  - Inngest (SDK v4) for background jobs and reminders: `src/server/jobs/`, served at `/api/inngest`.
  - Vercel AI SDK v7 + Groq (free plan) for AI: `src/server/ai/` (provider chosen only in `index.ts`).
  - MCP (Day 21): `@modelcontextprotocol/server` v2 (`@modelcontextprotocol/client` in E2E only); OAuth from Better
    Auth's `@better-auth/mcp` + `@better-auth/cimd` (all `@better-auth/*` at the same version as `better-auth`).
  - Flutter 3.50.1 in `mobile/` (Day 34): Riverpod 3, go_router 18, dio 5, flutter_appauth 13,
    flutter_secure_storage 11, freezed 4, timezone, url_launcher 6 (Day 35), firebase_core 5 + firebase_messaging 17
    (Day 36). Commands in `mobile/README.md`; CI `.github/workflows/mobile.yml`.
- **Commands:** `npm test` (PGlite; set `TEST_DATABASE_URL` to also run the race tests on real Postgres),
  `npm run test:e2e` (Playwright; needs Postgres on :5432, wipes `meetready_e2e`; `E2E_SKIP_BUILD=1`,
  `E2E_BROWSER_CHANNEL=chrome`),
  `npm run typecheck`, `lint`, `format:check`, `npx drizzle-kit check`, `npm run build`. CI runs the same, with a
  Postgres 18 service (same major version as Neon). Smoke tests against a live URL:
  `SMOKE_URL=https://… npx playwright test --config playwright.smoke.config.ts`.
- **Env** (`.env.example` holds names only, never values): `DATABASE_URL` (+ `DATABASE_URL_UNPOOLED` for
  migrations), `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (derived on Vercel), `GOOGLE_CLIENT_ID/SECRET`, optional
  `RESEND_API_KEY`, `EMAIL_FROM`, `DEMO_BOOKING_PATH`, `NEXT_PUBLIC_SENTRY_DSN` (+ build-time `SENTRY_ORG`,
  `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN`), `KV_REST_API_URL` + `KV_REST_API_TOKEN` (or the `UPSTASH_REDIS_REST_*`
  names; both or neither), `INNGEST_EVENT_KEY` + `INNGEST_SIGNING_KEY` + `INNGEST_SERVE_ORIGIN` (Production; or `INNGEST_DEV=1`
  locally), `GROQ_API_KEY` (Production; unset = AI off) + optional `AI_MODEL` and `AI_VOICE_MODEL` (Day 40,
  default `openai/gpt-oss-120b`).
  Optional `MCP_ALLOW_DCR=1` (Day 21; off = CIMD only).
  E2E only: `GOOGLE_CALENDAR_API_URL`, `GOOGLE_REVOKE_URL` (a fake Google on :3101), `GROQ_BASE_URL` (a fake Groq
  on :3102; E2E sets `GROQ_API_KEY` to a placeholder, so AI is on there). Local dev uses the Neon `dev` branch, never `production`.

## Rules and gotchas learned the hard way

- **Security:** the user id always comes from the session, never the request. Every host query is scoped to
  that user and has an IDOR test. Server actions re-validate input with Zod.
- **Static pages can't read the clock:** `new Date()`, or a `TZDate`, which reads it in its constructor. Read
  time in the browser, or inside `<Suspense>`.
- **Never export plain functions or constants from `"use client"` files to server code.** The server gets a
  reference instead: `cityName` (Day 6) and `REPO_URL` (Day 7) both broke this way. Shared helpers live in
  `src/lib`.
- **Static pages bake env vars in at build time.**
- **Grid/flex overflow:** use `minmax(0, …)` / `min-w-0`.
- **Time:** store UTC; host hours are wall times converted date by date (DST tested); `availabilityWindows`
  feeds both slots and bands.
- **Colour means time of day only.** UI actions are navy. No emoji, no middle-dot meta strings, no all-caps
  labels.
- **Zod 4 skips a missing optional key entirely, refinements included.** Required fields must not be
  `.optional()` (Day 10 story).
- **Nested form errors:** use `fieldErrorsByPath`, not `z.flattenError` (first path segment only).
- **`useFieldArray.update()` remounts the row:** put focus back yourself.
- **E2E tests:** each test makes its own host (fixtures); never share data between tests. No retries: run new
  tests with `--repeat-each 3` and fix flakes at the cause. Playwright starts `webServer` before `globalSetup`.
- **Zod 4 runs object refinements after a field fails its FORMAT check, with the raw value.** Refinements that
  read several fields use `when: noIssuesYet`; `never-throws.property.test.ts` covers every input schema.
- **Streaming pages send 200 first.** Real 404s for public pages come from `proxy.ts` (rewrite to `/_not-found`).
- **Migrations are additive** (they run before the build; old code serves until the new build is live).
- **Sentry v11:** `sendDefaultPii` is gone; `dataCollection` defaults to collecting everything, so keep
  `DATA_COLLECTION` explicit. `withSentryConfig` comes from `@sentry/nextjs/config`. Drizzle errors carry query
  values (`params:`), redacted by the scrubber.
- **New top-level routes are also possible usernames:** add them to `RESERVED_USERNAMES` and proxy's `APP_ROUTES`.
- **Env files:** `KEY=` arrives as `""`, not missing. Optional env vars use `emptyAsUnset`.
- **Browser scripts:** use `locale: "en-US"` when checking AM/PM text. Don't depend on "today"; pick a fixed
  day. The booking page opens on today, which runs out of times late in the host's day: E2E picks a day with
  `openRoomyDay` (≥ 4 free times), also when rescheduling (Day 23 story: CI failed at 3 PM Dhaka). A test that checks a day's FIRST time needs a WHOLE day: pass the full count (`openRoomyDay(first, 28)` in round-robin; Day 34 story 8: CI failed at 8 AM Dhaka). Same for a test that clicks the nth time: folding (after 8 PM) and the notice hide times, so ask for a whole day of that host's (`openRoomyDay(gracePage, 16)`; Day 36 story 9: CI failed at 6:25 PM Dhaka). Reproduce an hour-dependent failure by changing the page's `timezoneId`, not by waiting. Use exact role names (`exact: true`): accessible names like "Move question 1 up" contain "Question".
  Empty the email outbox at the start.
- **Rate limits are shared state.** Every E2E visitor sends its own random `x-forwarded-for` (fixtures), which the
  app trusts off Vercel; on Vercel, Vercel overwrites it. A new public endpoint gets a line in `LIMITS`.
- **Next's route announcer is an empty `role="alert"`** on every page: find messages by text, not by role alone.
- **Edits made on GitHub's website skip the pre-commit hook:** run `npm run format` before the next commit.
- **Google Calendar in tests:** never the real Google. Unit tests pass a fake `ExternalBusy` or fake `fetch`; E2E
  uses `connectCalendar(db, host)` (seeds encrypted tokens with Better Auth's `symmetricEncrypt`) and
  `fakeGoogle.setCalendar(token, { busy, down })`. The consent screen itself is covered by checking the URL
  Better Auth builds (`link-calendar.test.ts`).
- **Never call Google inside a DB transaction** (it would hold the per-host lock): fetch first, pass `externalBusy`.
- **Better Auth reports every token refresh failure the same way** (`FAILED_TO_GET_ACCESS_TOKEN`): treated as
  `access_lost`. Sign-in never overwrites the stored refresh token or the scopes.
- **Google OAuth states (checked 13 Nov):** Testing = anyone can sign in (name/email/picture are exempt), but
  sensitive scopes are test users only and expire after 7 days. Published + unverified = anyone, after an
  "unverified app" warning, 100 accounts ever. Look at the console (Audience page) before explaining an OAuth
  error: Day 15 story.

- **Google writes:** never inside the booking transaction, always through `syncBooking` (idempotent), and the fake
  Google stores events and counts them as busy (`fakeGoogle.events(token)`, `setCalendar(token, { eventsDown })`).
- **Assertions in a loop need a count first** (Day 16 story: a loop over zero emails passed).
- **The booking widget is laid out by its own width** (`@container` + `@min-[42rem]:`), not the window: it's
  embedded in places of different widths (public page, guest's booking page). Times are a grid (Day 16
  follow-up); the "Times on …" group and `button[aria-pressed]` contract for tests is unchanged.

- **Background jobs (Day 17):** never put names, emails or tokens in an event or a step's return value (Inngest
  stores them); read them from the database inside the step. Every side effect gets its own step and must be safe
  to run twice. Anything time-based in an email built by a job comes from the event (`at`), not the clock, or a
  retry won't match its idempotency key. Handlers read time through `deps.now()` (tests pass a fixed clock).
- **Inngest locally:** `npx inngest-cli@latest dev` (UI on :8288) and `INNGEST_DEV=1` for the app. Without either,
  jobs run inline. E2E sets the Inngest variables to empty on purpose. The free plan caps a run's life at 30 days
  (sleeps included): don't sleep until a far-off date, sweep instead.
- **AI (Day 18):** the guest's text is untrusted input to the model: fence it, give the model no tools it doesn't
  need, require a schema, and clean the output in code (`cleanBrief`) whatever the prompt says. Never send more
  than the feature needs. AI SDK errors carry the prompt and raw output: report only the kind of failure, through
  `scrubError`. Unit tests never call a model (`mockModel`); behaviour on real models is `npm run eval`. A new AI
  route gets its own lines in `LIMITS` and logs to `ai_calls`.
- **AI tools (Day 19):** the model writes plain dates/hours/zone names; code validates and does the arithmetic.
  Give it a calendar to copy dates from; anything that needs no language (widening a search) is code's.
  What's shown or acted on comes from tool results, never the model's text. Groq free = 8,000 tokens/minute per
  model: evals retry 429s (`src/test/eval-rate-limit.ts`, a few minutes per run); the app doesn't. Fields a model fills under a strict
  schema are required + nullable, never `.optional()`. Tools read; writing stays in our own forms.
- **AI in E2E (Day 20):** AI is ON in E2E (fake Groq), so every booking with notes gets the fake's fixed brief. An
  assistant test scripts the fake with a random marker in the guest's message; the tool and database stay real.
  The assistant searches 14 days from the server's real clock, so its specs pick a weekday 8–10 days ahead
  (the one exception to "pick a fixed day").
- **Before claiming existing behaviour, read it, and make a new test fail once on the old code** (Day 20 story).
- **MCP / OAuth (Day 21):** the host is the token's subject; tools take no user id. Guest-written text reaches the
  host's assistant: return it labelled (`guestWrote`). JWT access tokens can't be revoked by themselves: the route
  checks the consent. A new OAuth client in tests must be linked to the resource (`invalid_target` otherwise).
  Playwright's `page.route` doesn't catch HTTP redirects: read a 302's `Location` with `maxRedirects: 0`. Check
  what real clients speak before following a library's strict setting (`legacy: "reject"`).
- **MCP protocol versions (Day 22):** the SDK's `Client` defaults to `versionNegotiation: 'legacy'` (2025-11-25).
  Elicitation forms (`inputRequired`) exist only on 2026-07-28: pin `{ mode: { pin: "2026-07-28" } }` in tests that
  need them. Check the negotiated version before debugging a feature that exists in one version only. A write tool
  called by an AI will be retried: design the "already done" answer.
- **New MCP tools don't appear in Claude by themselves** (Day 22, after deploy): Claude caches a connector's tool
  list (instructions are re-read). Refresh or reconnect the connector, then a new chat. Runbook troubleshooting.
- **A tool's input schema is a public API** (Day 24): a new REQUIRED field breaks every call from a client holding
  the cached old schema. Fields added later are optional (`nullish`); the "required + nullable" rule is for
  schemas sent to a model under strict mode (Groq), not for MCP fields added after release.
- **"Latest change" columns** (Day 24): `changed_by_client` describes only the latest cancel or move. Emails are
  safe (they read the row at the change's `sequence`); anything else must ask which change was the latest
  (`booking-labels.ts`).
- **"X doesn't block Y" tests need X to OVERLAP Y** (Day 24 story): adjacent isn't overlapping, and a start that
  isn't on the slot interval fails for the wrong reason. Remove the code under test once and watch the test fail.
- **GROUP BY with bound parameters** (Day 25 story): the same expression in SELECT and GROUP BY becomes two
  parameters, and Postgres refuses it ("must appear in the GROUP BY clause"). Group by position.
- **Charts** (Day 25): colour means time of day, so data marks are steps of one navy (`--chart-1..3`), checked with
  the dataviz validator in `--ordinal` mode, both themes. A legend, a table view and tooltips on focus too; no
  chart library.
- **Shared components with a second caller** (Day 25 story): pass the difference in (the widget's `Mover`), don't
  import the caller's code into the shared component.
- **Validate where the action happens** (Day 26): SSRF checks at save time AND inside the HTTP client's DNS lookup
  (rebinding). Never follow redirects from a URL a user typed.
- **"After reload, count = 0" can pass on a page that hasn't rendered yet** (Day 26 story): wait for the element
  (`toBeVisible` in a `toPass` loop), and check "gone" with something positive that should be there instead.
- **Theme (Day 26):** never read the theme on the server (it's in localStorage). Dark styles use the `dark:`
  variant or the variables, never `@media (prefers-color-scheme)` directly, or an explicit Light/Dark choice won't
  apply. A test that opens a menu on a streaming page waits for the content above it first (Day 26 story).
- **Secret scanning (Day 26 story):** `whsec_…` in `signing.test.ts` is the spec's public test vector. GitHub flags
  it as a Stripe secret; close such alerts as "Used in tests". Never commit a real one.
- **Embeds (Day 27):** a new page that other sites may frame needs its own header rule (rules add headers, never
  remove them). Never put private data in a `postMessage` from a frame (any site can embed). Inside a frame,
  measure your own box, not the document (body's min-height = the iframe), keys never reach the parent, and
  links must open in a new tab (our other pages refuse framing). Test from another SITE (127.0.0.1 vs localhost).
- **Teams (Day 28):** a conditional UPDATE protects one row; a cap across rows (members per team) needs a lock on
  the parent row. GETs never change state (link previews open links). Outsiders get 404, never 403. URL rules match
  whole path segments (Day 28 story: `startsWith("/dashboard")` matched the username `dashboard-fan`). Whenever a
  repo doc changes, update its project copy too (`claude/meetready-v2-*.md`, including `deploy.md`).
- **Several locks in one transaction (Day 29):** always in one global order (sorted ids), or two bookings sharing
  hosts deadlock (40P01). A join table multiplies rows: dedupe before counting. A lookup by name that stops being
  unique (username + slug, once teams share slugs) must compare ids.
- **Rate-limit tests (Day 29 story 6):** windows are aligned to the clock and the previous one is weighted down, so a
  burst that crosses a boundary counts low. Bursts start early in a window (`startEarlyInWindow` in
  `e2e/rate-limit.spec.ts`).
- **Emails from jobs (Day 29 story 5):** `PermanentEmailError` (any Resend error except rate limits, Resend's own
  5xx and nameless ones) is reported once and answered `rejected`; everything else throws and is retried. Without a
  domain, every email to anyone but Sakif is a permanent refusal: expected, one Sentry issue each.
- **The landing page is documentation** (Day 28 follow-up: it still listed shipped features as "coming next").
  When a feature ships, update `FOR_HOSTS` / `FOR_GUESTS` / `AI_FEATURES` / `COMING` and the FAQ in
  `src/app/page.tsx` in the same change.
- **`eval.log` was removed from the repo** (Sakif's call, after Day 31): eval results live on his laptop.
- **Changing existing data (Day 30 story 4):** check it against its own facts (the meeting's `booking_hosts`), not
  today's settings (the event type's host list), or you offer what the constraint then refuses.
- **A bug fixed once is a pattern (Day 30 story 2):** search for every copy. Anything that starts from a booking
  finds its event type by ID (`eventTypeForBooking`), never username + slug.
- **Overlapping protections (Day 30 story 3):** a race test of "one wins" passes if any layer works. Assert how
  the loser lost (`slot_unavailable` = the locks, `slot_taken` = the constraint).
- **A role that becomes plural (Day 30 story 5):** "the host did it" needs "which host" (`changed_by_host_id`).
  Words on screen describe data: when its meaning changes, update the sentences too (story 1).
- **Constraints protect facts, not decisions (Day 31 story 1):** read → decide → write needs the transactions to
  take turns (write skew). Round-robin locks the whole pool so counts are true; the race test checks the split.
- **A value whose shape stops fitting a case must fail loudly** (Day 31 story 2: a flat busy list for round-robin
  throws). Apply a safety rule at the level it protects (story 3: an unreadable calendar removes one host).
- **E2E on the booking page:** times outside the guest's 8 AM–8 PM fold away (Day 9); email HTML escapes `'` as
  `&#x27;`. Check what the page shows before calling a failure a bug (Day 31 story 4). Never assume the visible
  month has another bookable day: on the last weekday of a month it doesn't. Use `openRoomyDay` /
  `openAnotherDay` (they move to the next month), and wait for the new month by name (Day 31 story 5). Leaving the
  details form for another day OR month keeps the typed draft.
- **One answer, one code path (Day 32 story 1):** the assistant's search and the page's grid call the same functions
  (`findSlots` ↔ `/api/slots`). A copy drifts with every change. Tell a model what it can't do, check it in an eval,
  and make a wrong reply harmless by structure (story 2). `limits.test.ts` pins `LIMITS`: add new ones there too.
- **REST API (Day 33):** a client must send `resource=urn:meetready:api` on the authorize, token AND refresh
  requests; without it Better Auth still issues a token (for no API) and every call is 401 (`oauth.test.ts` pins
  it). Refresh tokens rotate with reuse 0: the app must run ONE refresh at a time. A new endpoint needs its route
  file, an entry in `openapi.ts` (`openapi.test.ts` fails otherwise), and a response parsed with its schema in
  `endpoint.test.ts`. Responses may gain fields, never lose them; breaking = `/api/v2`.
- **E2E, a day picked on another page (Day 33 story 1):** open it with `openDay(page, label)`, which moves to the
  day's month first. A fresh page opens on the month of its first free time, not the other page's (another host's
  page, e.g. London hours, can still be on the earlier month). Never click a day by name without it.
- **The booking page skips an empty month (Day 33 story 6):** until the guest picks a month, an empty current
  month moves the calendar on by one (`AUTO_AHEAD` in `booking-widget.tsx`, set during render). Before, the last
  evening of every month opened on "No free times in …" and every E2E test that books failed then. The
  regression test blocks the rest of the month with date overrides, so it doesn't depend on the clock.
- **E2E, the app's custom scheme (Day 33 story 2):** a tab sent to `io.github.sakifazwad.meetready:` sits behind
  Chrome's "open this app?" prompt and stops taking clicks. Do the consent in its own tab (`context().newPage()`),
  read the code from the consent POST's JSON, and close the tab. A deterministic failure isn't a race: find what
  differs before writing a retry.
- **Flutter + AppAuth on Android (Day 34 story 9):** `MainActivity` must NOT have `android:taskAffinity=""` (the
  Flutter template adds it). With it, the redirect lands in another task and AppAuth logs "No stored state",
  reporting a cancel. Debug builds log each request and sign-in step (`[api]`, `[oauth]`, `[auth]`); read those
  before guessing.
- **Handing off to an app from a page (Day 34 story 7):** Chrome on Android opens another app only from a tap, not
  from a script after a `fetch`. The consent page shows "Open the MeetReady app" (a plain link) whenever the
  redirect isn't http(s); don't remove it because desktop Chrome or the E2E seems fine without it.
- **The app follows `actions`, never its own copy of the rules (Day 35).** A flag is true when fetched: re-ask at
  the moments it can change (start, end, resume, after a 409) rather than comparing times in Dart. No optimistic
  updates for anything that emails someone.
- **Android updates need the same signing key (Day 35).** CI APKs are signed with the upload key from secrets; a
  missing secret fails the job (a throwaway key would block every later update). A laptop `flutter run` (debug key)
  ↔ CI APK switch needs one uninstall.
- **Windows + Kotlin plugins (Day 35 story 5):** `kotlin.incremental=false` in `mobile/android/gradle.properties`.
  The repo is on D: (`D:\MeetReady V2\meetready-day1\meetready`), the pub cache on C:, and Kotlin's incremental
  caches can't relate paths across drives ("Could not close incremental caches"). Don't remove it.
- **Push notifications (Day 36):** FCM has no idempotency key: a retried send must REPLACE itself on the phone (the
  Android tag). Never put anything in a notification you wouldn't show on a lock screen. A uniqueness rule for
  privacy goes on what routes the message (the FID), not on what names the row. FCM addresses phones by Firebase
  Installation ID (`message.fid`, FID mode on in the manifest); the registration-token APIs are deprecated and
  must not be mixed in (Day 36 story 7). Code that can run before Dart
  (FCM waking a closed app) needs native config (`google-services.json`), not Dart options.
- **Voice (Day 40):** a model may PROPOSE, a person confirms with a click; the confirm token never reaches the
  model. What's read back comes from the database, never the model's text. A new browser capability (mic, camera)
  starts with `security-headers.ts` (Day 40 story 1: `microphone=()` would have looked like "the user said no").
  Reused functions bring their vocabulary: rename tool names in messages for a new caller (story 4). On the server,
  a browser capability is "unknown" (null), not false (story 5). Check who imports a module before importing from
  it: `src/server/ai/index.ts` ← jobs, so wiring that needs jobs lives in `voice-deps.ts` (story 3). A browser test
  that presses a button waits for `toBeEnabled()` (hydration). Count model calls per user action: data every
  command needs goes in the prompt, choices without language are code's, and a run stops when its outcome is known
  (story 7: four calls per move blew 8,000 tokens a minute). `E2E_SKIP_BUILD=0` still SKIPS the build (any value
  does): unset it to rebuild.
- **Files another process polls for appear complete (Day 40 story 8):** write under another name, then `rename`
  (atomic on one disk). The E2E outbox writes `….html.part`, then renames: `writeFile` alone let a test read "".
- **Free times have ONE implementation (Day 39):** `findFreeTimes`. A new screen that shows times calls it; never
  copy its steps (three copies had drifted). Reads use cached Google; writes (book, move) re-check live under the
  locks. Errors an API client acts on get their own `code` (`slot_unavailable` = reload times).
- **E2E times worked out by hand (Day 38):** a second host or guest in another zone uses `GMT_ALL_YEAR`, never a
  zone with summer time (London broke four specs' arithmetic from 28 March to October). Summer time belongs in unit
  tests. Compare offsets as numbers: Intl writes zero as `GMT` or `GMT+00:00` depending on the Node version (story 2).
- **The release key is pinned (Day 38):** `mobile/android/upload-cert.sha256`. A different key fails the release job.
  A new key (lost keystore) is a deliberate commit to that file, and phones must uninstall to switch.
- **"Secret" alerts (Day 38):** check what a value can do before rotating. Firebase API keys ship in every APK and
  are restricted (package + certificates), not hidden; real secrets (service account keys) stay in Vercel.
- **Releases (Day 37):** the versionCode is `mobile.yml`'s run number, so releases must stay in that workflow
  (a new workflow restarts at 1 and every phone refuses it: story 1). A release needs `pubspec.yaml`'s version, a
  `## X.Y.Z` changelog section and the tag `mobile-vX.Y.Z` to agree. GitHub shows every newline in release notes
  as a line break: the script unwraps (story 2). An immutable release can't change after publishing, and its tag
  can't be reused: a bad release is fixed by the next version. Every release must show the same certificate
  fingerprint (a different key can't update existing installs).
- **CI builds the APK on Java 21** (Day 36 story 10), like Android Studio's bundled JDK on the laptop: release
  builds run lint vital on plugins too, and its Kotlin analysis needs Java 21 (`List.removeLast`). The app still
  targets Java 17 bytecode. Keep CI's toolchain matched to the laptop's.
- **Riverpod 3 rebuilds only LISTENED providers (Day 36 story 8):** a test that `read`s a provider whose async
  dependency changes waits forever on `.future`. Keep it listened (`container.listen`), as the app root does for
  `pushControllerProvider`, and let async dependencies (auth) load first.
- **File paths aren't URL paths (Day 36 story 6):** Sakif runs tests on Windows, where `path.relative` gives `\`.
  Anything that turns a file path into a URL or a route normalises with `split(sep).join("/")`.
- **CI `check` runs about 8–10 minutes** (Day 36 story 12): its limit is 15. If it grows past that, shard the unit tests
  (`vitest --shard`) rather than raising the limit again.
- **The full unit suite takes over 15 minutes in the cloud workspace** (Day 36): run it in the background
  (`npx vitest run --reporter=dot > /tmp/unit.log`), and the changed files' tests in the foreground first.
- **`EventInfo.team` routes the widget's requests** (`ownerOf` → `/api/slots?team=…`) as well as naming the host:
  never drop it to change wording. A one-host team meeting (round-robin) keeps `team` and is named by its host
  (`bookingEventInfo`, `shortName`). "Has co-hosts" is `coHosts.length > 0`, not `team !== null` (Day 31 story 6).
