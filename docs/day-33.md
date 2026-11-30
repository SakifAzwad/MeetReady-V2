# Day 33: A REST API for the mobile app (Flutter, part 1)

**Result:**

- **`/api/v1`**, a versioned REST API over the host's own data: `GET /me`, `GET /event-types`,
  `GET /bookings?from=&to=` (at most 42 days, cancelled ones included), `GET /bookings/{id}` (notes, answers, AI
  brief, Meet link, and what the host can do now), `POST /bookings/{id}/cancel` (the guest is emailed) and
  `PUT`/`DELETE /bookings/{id}/no-show`. Guide: [docs/api.md](api.md).
- **Signed in by the existing OAuth server** (Day 21), as a second protected resource: tokens for the API say
  `aud = urn:meetready:api`, so an MCP token is refused here and the other way round.
- **The app is registered by a migration** (0017): the public client `meetready-mobile`, PKCE required, redirect
  `io.github.sakifazwad.meetready:/oauth/callback`, linked to the API resource only. Nothing to set up by hand in
  any environment.
- **Every request passes the same five checks** (`src/server/api/endpoint.ts`): token → the host still allows the
  app → scope → rate limit (`api_host`, 300 per 10 minutes) → input. Errors are RFC 9457 problem details with a
  stable `code`; 401/403 carry an RFC 6750 challenge.
- **An OpenAPI 3.1 document** at `/api/v1/openapi.json`, generated from the same Zod schemas the routes use (valid
  per Redocly). A test fails if a route exists without its entry.
- **A Bruno collection** in `bruno/` that signs in exactly as the app will.
- **Also:** the dashboard's "AI assistants" card is now **Connected apps** (the app shows as "MeetReady app (on
  your phone)", with Disconnect); the consent page says when it's MeetReady's own app; the privacy page has a
  paragraph for the app; the landing page lists the app under "Coming next". A fix to the round-robin E2E test,
  which failed on the last day of a month (story 1). Follow-up: the booking page now opens on next month when this
  month has no free times left (story 6).
- **Tests:** 6 OAuth tests that run the app's whole sign-in in-process on the real Better Auth (`oauth.test.ts`),
  16 endpoint tests on a real database (`endpoint.test.ts`), 4 for the OpenAPI document, 1 for the first-party
  flag, and the two new input schemas in the never-throws property test. 1 new E2E (3 runs in a row). Full suite:
  see the handoff.
- **Setup:** migration 0017 runs in the build. Runbook **step 26** (about 10 minutes, Bruno optional).

## 1. Decisions (Sakif's picks, from the options proposed)

### The API is its own OAuth resource

The MCP server's tokens are bound to `{origin}/api/mcp`. Reusing them for the REST API would mean one token works
on both, so a token leaked from one (Claude's servers hold MCP tokens) would open the other. Better Auth's
`resources` option supports several resources, each with its own clients: the app is linked to the API only, and
assistants that register through CIMD are linked to MCP only. So each client can only get tokens for its own API.

The identifier is a **URN** (`urn:meetready:api`), not the API's URL. The identifier names the API, not where it
runs, so the client's link to it can be a migration that's identical in every environment. Deployments still
can't take each other's tokens: the issuer (the deployment's own URL) is checked too (story 4).

### A migration registers the app (Sakif picked "automatic, in the migrate step")

The plan was an upsert in `scripts/migrate.mts`. A migration file is run by that same script, and it also runs
everywhere else a database is made: `npm run db:migrate` locally, the E2E database, every unit test's PGlite. A
script would have needed the app's URL (to name the resource) and would have run only on Vercel. The client row is
`ON CONFLICT DO UPDATE`, so re-running it puts the values back. The same values live in `src/lib/api.ts`, and a
test checks the two match.

### Public client, PKCE, a private-use scheme

- **No secret:** anyone can unpack an APK and read one. A public client proves nothing about itself; PKCE proves
  that whoever exchanges the code started the sign-in.
- **The redirect** is `io.github.sakifazwad.meetready:/oauth/callback`: reverse-DNS of a domain Sakif controls
  (`sakifazwad.github.io`), as RFC 8252 asks, so no other app is likely to claim it. It's also the Android
  `applicationId`, fixed for good once the app is on Play.
- **Not https App Links yet:** they're safer (Android checks the site vouches for the app), but need a domain we own
  and `/.well-known/assetlinks.json`. On the backlog for the domain day.

### Keep the consent screen for our own app

Better Auth can skip consent for a trusted client, but then there's no consent row, and the consent row is what
Disconnect deletes. The API checks it on every request, as the MCP route does, so Disconnect is immediate even
though JWTs can't be revoked. The cost is one approval at first sign-in. The page words it differently: "MeetReady's
own app, for your phone" and "what it shows stays between your phone and MeetReady".

### What the API sends back

| Choice                                        | Why                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------- |
| UTC instants, plus the host's `timeZone`      | Machines get values, not sentences (MCP formats times for a model; the app converts)   |
| Lists wrapped: `{ "bookings": [...] }`        | A field (`truncated`) can be added without breaking anyone                             |
| A range of at most 42 days instead of paging  | The app asks for days and weeks; a bounded window is simpler than cursors and as safe  |
| `null`, never a missing field                 | One shape per model in Dart                                                            |
| `actions: { cancel, markNoShow }`             | The rules live in one place (the server's `WHERE` clauses), not copied into the app    |
| No `additionalProperties: false` in responses | Adding a field is not a breaking change for a strict client                            |
| Cancel by POST, no-show by PUT/DELETE         | A cancelled booking still exists (it's an action); a no-show mark exists or doesn't    |
| Repeats are harmless                          | A phone loses responses: cancelling twice answers 200, and only the real change emails |

### Cancelling from the app is "by hand"

The app is the host's own screen, like the dashboard, not an assistant acting for them. So `cancelBookingAsHost` is
called without `byAssistant`: no "Cancelled through Claude" receipt, and the Bookings page says "Cancelled by you".

### No CORS, nothing cached

Native apps don't send CORS requests. Adding CORS headers would only let a script on someone else's website call
the API with a token it got hold of. Every answer is `Cache-Control: no-store`: it's one person's data.

### Not built (backlog)

https App Links; protected-resource metadata for the API (RFC 9728 discovery: the app is configured, so nothing
needs to discover it); team event types in `/event-types`; API keys for third parties; ETags.

## 2. Before Day 34: set up Flutter on Windows

Day 34 is Flutter. These steps take about an hour, mostly downloads. Docs checked on 30 Nov 2026 (Flutter 3.50).

1. **Check the machine:** Windows 10/11 64-bit, about 20 GB free, virtualization on in the BIOS (for the emulator).
2. **Flutter SDK through VS Code:** install the **Flutter** extension (`Dart-Code.flutter`). `Ctrl+Shift+P` →
   **Flutter: New Project** → **Download SDK** → choose `C:\dev\flutter` (no spaces; not Program Files) →
   **Add SDK to PATH** → close every terminal and restart VS Code.
3. **Android Studio** (latest stable) → **More Actions → SDK Manager**:
   - SDK Platforms: the first entry with **API Level 36**.
   - SDK Tools: Android SDK Build-Tools, Command-line Tools, Emulator, Platform-Tools, CMake, NDK (Side by side),
     and **Google USB Driver** (for the Pixel).
4. **Licenses:** `flutter doctor --android-licenses`, accept each.
5. **Developer Mode:** `start ms-settings:developers` → on (Flutter plugins need symlinks on Windows).
6. **Your Pixel 6 Pro:** USB debugging (on since the bot project). If scrcpy's own `adb` is first on PATH, you'll see
   "adb server version doesn't match": use the SDK's `platform-tools\adb` and drop the other from PATH. An emulator
   (Device Manager → Pixel, API 36, x86_64, hardware graphics) is optional.
7. **Check:** `flutter doctor -v` (Flutter, Android toolchain, Android Studio and a device all ✓), and
   `flutter devices` lists the phone. In a scratch folder: `flutter create hello_test`, `flutter run`, change a
   string, press `r` (hot reload). Delete the folder after.
8. **Send me** the output of `flutter doctor -v` and `flutter --version`: Day 34 pins package versions from what's
   actually on your laptop (my workspace can't download Flutter or pub.dev packages).

On Day 34, `adb reverse tcp:3000 tcp:3000` lets the phone reach your local dev server as `http://localhost:3000`,
so the issuer and the redirect rules are exactly the web's.

## 3. Likely interview questions

- **Why not reuse the MCP tokens for the REST API?** An audience says which API a token is for. One token for both
  would let a leak from either open the other. Two resources, each client linked to one.
- **How does a mobile app do OAuth without a secret?** It can't keep one. It's a public client: PKCE ties the code to
  the app instance that started the flow, the redirect is a scheme registered to the app, and the system browser
  (not a WebView) shows the sign-in, so the app never sees the password.
- **How do you revoke a JWT?** You can't, by itself. The API checks the consent row on every request (one indexed
  query), and Disconnect deletes it and revokes the refresh token. The access token still verifies, but the API
  stops honouring it at once.
- **How do you keep docs and code in sync?** The OpenAPI document is generated from the Zod schemas that validate
  requests and type the handlers. Every endpoint test parses the response with its published schema, and a test
  fails when a route has no entry.
- **Why 404 for another host's booking, not 403?** A 403 would confirm the id exists. Both cases go through the same
  scoped query and get the same answer.
- **How is it versioned?** In the path. Within v1, fields may be added, never removed or changed; responses don't
  forbid extra fields, and lists are objects. A breaking change ships as `/api/v2` beside v1.
- **What makes cancel safe on a flaky network?** It's idempotent in effect: a repeat finds the booking already
  cancelled and answers 200 with it, without emailing again. The no-show uses PUT and DELETE, idempotent by HTTP.

## 4. Stories (problems hit and how they were solved)

### 1. A test that failed only on the last day of the month

**Problem:** CI went red on Monday 30 November: the round-robin E2E timed out waiting for "Tuesday, 1 December
2026". The first guest's `openRoomyDay(…, 24)` looks for a day with 24 free times. By 1:30 PM, today had fewer, so
it moved on to the next month and picked the 1st. The second guest's page, freshly opened, showed November, and the
test clicked a December day by name.

**What I did:** reproduced it on the same date first (same error, same line), then wrote `openDay(page, label)`:
it reads the month from the day's name, moves the calendar forward until it shows that month, then clicks. Three
runs in a row pass on the failing date. I searched for other tests that pass a day from one page to another and
found none; that search was too narrow (story 6 found two).

**Lesson:** a value carried from one page to another carries hidden context (here, which month is on screen). And a
date-dependent failure is proven on the date it fails, not explained away; tomorrow it would have been green with
nothing fixed (Day 31 story 5 was the same mistake in a different helper).

### 2. My first explanation was wrong

**Problem:** the new E2E failed at Disconnect: the button didn't respond, deterministically. The dashboard streams,
and a click before React hydrates is lost, so I guessed hydration and wrote a retrying helper. It failed three
times out of three.

**What I did:** looked at what the tab had done just before. It was the tab that had approved the app, and the
consent page then sent it to `io.github.sakifazwad.meetready:/…`, a scheme Chrome hands to the operating system
behind an "open this app?" prompt. Clicks in that tab stopped working (most likely that prompt: moving consent
out of the tab was the one change that fixed it). Consent now happens in a tab of its own that's
closed afterwards, like the system browser tab the real app opens. Three runs pass. I removed the retrying helper:
it fixed nothing, and its comment would have recorded the wrong cause.

**Lesson:** a deterministic failure isn't a race. Before writing a fix, look for what's different about this test
from the ones that pass (here, the custom scheme). And when a theory is disproved, undo the code that came with it.

### 3. A token for no API in particular

**Problem:** what happens if a client forgets `resource`? I wrote a test to find out rather than assume. Better Auth
still issues a token (200), just not one for this API.

**What I did:** the verifier refuses it (wrong audience), so a client that forgets gets 401s, never data. The test
pins that, and docs/api.md says in its first list that `resource` is required on the authorize, token AND refresh
requests. The Bruno collection sends it on all three.

**Lesson:** probe the edges of a library you depend on with a test, and write the answer down where the next client
author will look. It's the mistake Day 34 would otherwise make.

### 4. Choosing the audience: a URL or a name

**Problem:** Better Auth's `requireMcpAuth` accepts only an https URL as the resource, and a URL resource would have
needed each deployment's address inside the migration that links the app to it. A preview's URL changes on every
deploy.

**What I did:** a URN audience (`urn:meetready:api`) and my own small verifier built from Better Auth's
resource-server functions (`verifyAccessTokenRequest` with the in-process keys). Then the risk that choice brings:
a Neon preview branch starts as a copy of production's database, signing keys included, and the audience is the
same everywhere. Only the issuer separates a preview's tokens from production's. A test signs in on one deployment
and verifies on another: refused.

**Lesson:** when a design removes one safeguard (a per-deployment audience), name what replaces it (the issuer) and
test that one.

### 5. Green on the first run

**Problem:** the in-process OAuth tests passed the first time: sign-in, tokens, verifier, refusals. A security test
that has never failed hasn't shown it can.

**What I did:** broke the code on purpose: let the verifier also accept the MCP audience. The "MCP token refused"
test failed, as it should. The same for the endpoints: dropping the host scope from the new range query fails "never
another host's", and dropping the consent check fails the Disconnect test. Each put back, all pass.

**Lesson:** make each security test fail once against broken code (the Day 20 rule), especially when everything is
green on the first run.

### 6. Follow-up: CI went red again the same evening, at 6:47 PM

**Problem:** after Day 33 was pushed, three E2E tests failed in CI, including `booking.spec`, which Day 33 didn't
touch. All three waited for the "Times on …" list that `openRoomyDay` expects on every page. I reproduced it here at
the same time: on 30 November after 5 PM the host has no times left this month, and the booking page opened on an
empty November saying "No free times in November 2026. Try the next month." No day was picked, so there was no
list. That isn't only a test problem: on the last evening of every month, every guest on every booking page saw an
empty month and had to press Next.

**What I did:**

- **The page:** while the guest hasn't chosen a month, an empty current month moves the calendar on by one month
  (`AUTO_AHEAD = 1` in `booking-widget.tsx`). The state is adjusted during render, not in an effect, so the empty
  month is never painted. Going back is still possible, and then the message shows.
- **A test that doesn't depend on the clock:** the host's date overrides block the rest of the current month, which is
  the end-of-month evening on any day. It failed on the old build ("November 2026", not "December 2026") and passes
  on the new one.
- **Two more copies of story 1:** the full suite, run that evening, found `team-booking.spec` clicking "Tuesday, 1
  December" on Grace's page. She works London hours, so she still had times in November and her page opened there.
  `booking.spec` had the same line (it passed only because the page now moves ahead). Both use `openDay` now. My
  search for story 1 had looked for one way of writing it; I searched again for the pattern itself.
- Full E2E suite on the failing evening, after the page fix: 59 of 60 passed; the one failure was `team-booking.spec`,
  fixed as above. Then the two fixed specs passed twice in a row.

**Lesson:** when a test helper's assumption fails ("the page always picks a day"), ask whether users hit the same gap.
Here they did, every month. And a search for copies of a bug has to look for what the code does, not for how one copy
was written.

## Next

Day 34 (Flutter): the app's skeleton (Riverpod, go_router, dio, freezed + json_serializable, models written by
hand), sign-in with `flutter_appauth` (system browser, PKCE, `resource` on every request), tokens in
`flutter_secure_storage` with one refresh at a time, and the today/week agenda on the host's clock.
