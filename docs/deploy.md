# Deploying MeetReady (Vercel + Neon)

> **Live since 12 Nov 2026:** <https://meetreadyv2.vercel.app> (Vercel project `meetreadyv2`, Neon project
> `meetready`, AWS US East 1). Demo booking page: `/sakifazwad18/intro`. The steps below are how it was set up;
> the domain and demo path are the real ones.

A one-time runbook. Secrets are pasted by you into Vercel, Neon and GitHub, never into the repo or a chat. Each
step says **why**, so it can be explained later. Expect about 30–40 minutes.

**What the code already does:**

- `vercel.json`: the build command and the function region (`iad1`, next to Neon's US East 1).
- `npm run vercel-build`: migrations first, then `next build`.
- `proxy.ts`: real 404s.
- `next.config.ts`: security headers.
- `.github/workflows/smoke.yml`: checks the live site after each production deploy.
- `src/app/api/inngest/route.ts`: where Inngest runs the background jobs (step 15).
- `src/server/ai/index.ts`: the only place that knows the AI provider is Groq (step 16).
- `src/app/api/mcp/route.ts` and `src/app/.well-known/`: the MCP server for AI assistants and its OAuth discovery
  (step 17).

## 0. Before you start

- CI is green on `main`, on GitHub's Actions tab.
- **Local development must not use the production database.** If your `.env.local` currently points at the Neon
  project's `production` branch:
  1. Neon → your project → **Branches** → **Create branch**, named `dev`, from `production`. It's a copy, so your
     test data comes along.
  2. On the `dev` branch: **Connect** → copy the pooled connection string → paste it into `.env.local` and `.env`
     as `DATABASE_URL`.
  3. Check that `npm run dev` still works.

  **Why:** from now on `production` holds real people's bookings. A local experiment, a seed script or a test
  must never touch it.

## 1. Create the Vercel project

1. Vercel → **Add New → Project** → import `SakifAzwad/MeetReady-V2`.
2. **Project name:** `meetreadyv2` (`meetready.vercel.app` was taken). The name becomes the free domain
   `meetreadyv2.vercel.app`.
3. **Framework:** Next.js, detected automatically. Leave the build command alone: `vercel.json` sets it.
4. Click **Deploy**. **The first build will fail** with `migrate: set DATABASE_URL`. That's expected: the database
   gets connected in the next step.

## 2. Connect Neon (with a branch per preview)

1. Neon → project `meetready` → **Integrations** → **Vercel** → **Add**. Sign in to Vercel if asked.
2. Choose the Vercel project `meetreadyv2`, and the Neon project `meetready` with the `production` branch for
   **Production**.
3. Turn on **"Create a branch for each preview deployment"** and **"Automatically delete obsolete branches"**.

**What it does:**

- It sets `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) in Vercel.
- **Production** uses the `production` branch.
- **Every preview** gets its own branch, a copy of production at that moment. A preview's migrations and test
  bookings never touch production.
- The free plan has a branch limit, so auto-delete matters.

## 3. Environment variables (Vercel → Settings → Environment Variables)

| Name                   | Value                                                            | Environments        |
| ---------------------- | ---------------------------------------------------------------- | ------------------- |
| `BETTER_AUTH_SECRET`   | new: run `openssl rand -base64 32` (not the one in `.env.local`) | Production, Preview |
| `GOOGLE_CLIENT_ID`     | from Google Cloud (step 6)                                       | Production, Preview |
| `GOOGLE_CLIENT_SECRET` | from Google Cloud (step 6)                                       | Production, Preview |
| `RESEND_API_KEY`       | from Resend (step 7)                                             | **Production only** |

**Not needed:**

- `BETTER_AUTH_URL`. On Vercel the app uses the production domain, or a preview's own URL
  (`src/lib/env-schema.ts`).
- `EMAIL_FROM`. The default is Resend's test sender.
- `DEMO_BOOKING_PATH`. It comes in step 8.

**Why:**

- **A new secret:** if your laptop's `.env.local` ever leaks, production sessions stay safe.
- **Resend in production only:** previews have no key, so their emails go to a temporary folder. A preview can
  never email anyone.

## 4. Deploy

Vercel → **Deployments** → the failed one → **⋯ → Redeploy**. In the build log, look for:

```
[migrate] up to date (ep-....us-east-1.aws.neon.tech)
```

Then open the site. The landing page should load.

**Why env vars come before the build:** the landing page is static, and static pages bake env vars in at build
time (Day 7 story). A variable added later needs a redeploy.

## 5. Domain

Vercel → **Settings → Domains**. You should see `meetreadyv2.vercel.app`. Use that exact URL in every step below.

## 6. Google sign-in

Google Cloud Console → the project you used on Day 2.

1. **APIs & Services → Credentials** → your OAuth client:
   - **Authorized JavaScript origins:** add `https://meetreadyv2.vercel.app`.
   - **Authorized redirect URIs:** add `https://meetreadyv2.vercel.app/api/auth/callback/google`.
   - Keep the `localhost` entries for local development.
2. **OAuth consent screen** (Google Auth Platform → **Audience**) → **Publish app**, so the status says **In
   production**.
   - **Why:** in "Testing" mode only the Google accounts you list by hand can sign in, so a recruiter would get an
     error page.
   - The app only asks for name, email and profile picture, so publishing needs no Google review.

**Previews can't sign in with Google.** Google only accepts redirect URLs registered in advance, and every
preview has a new URL. Guest booking works on previews; host sign-in is for production.

## 7. Email (Resend)

1. Resend → **API Keys** → **Create**, with "Sending access" → copy the key.
2. Vercel: `RESEND_API_KEY` = the key, **Production only** → redeploy.

**The limit:** with no domain, Resend's test sender only delivers to **your Resend account email**. Bookings work
for everyone; only guest emails to other people are dropped. Adding a domain later only changes env vars and DNS,
not code.

## 8. Your own booking page

1. On the live site: **Continue with Google** → onboarding (username `sakifazwad18`, timezone Asia/Dhaka) → set
   your availability → create the event type `intro`.
2. Book it once yourself, with your own email: you should get the guest and host emails with invites.
3. Vercel: `DEMO_BOOKING_PATH` = `/sakifazwad18/intro` (Production) → **redeploy**. The landing page's "See a
   live booking page" link now points there. It needs the redeploy because the landing page is static.

## 9. Smoke test after every production deploy

GitHub → repo **Settings → Secrets and variables → Actions → Variables**:

| Variable            | Value                            |
| ------------------- | -------------------------------- |
| `PRODUCTION_URL`    | `https://meetreadyv2.vercel.app` |
| `DEMO_BOOKING_PATH` | `/sakifazwad18/intro`            |

From the next production deploy on, the **Smoke test (production)** workflow runs by itself. Check the Actions
tab.

**Why variables, not secrets:** these aren't secret, and GitHub shows variables in logs, which helps when
something fails.

## 10. Error monitoring (Sentry), added on Day 13

1. [sentry.io](https://sentry.io) → sign up (the free **Developer** plan) → **Create project** → platform **Next.js**,
   name `meetreadyv2`. For alerts, pick "Alert me on every new issue": you get an email the first time each new
   error happens.
2. Collect four values:
   - **DSN:** Project → Settings → **Client Keys (DSN)**. It looks like `https://…@o….ingest.sentry.io/…`.
     It's public by design: it ships in the browser code and only allows _sending_ errors.
   - **Org slug** and **project slug:** from the URL, `sentry.io/organizations/<org>/projects/<project>/`.
   - **Auth token:** Settings → **Auth Tokens** (Organization Tokens) → **Create**. **This one is a secret:** it lets
     the build upload source maps.
3. Vercel → Settings → Environment Variables, for **Production and Preview**:

   | Name                     | Value          |
   | ------------------------ | -------------- |
   | `NEXT_PUBLIC_SENTRY_DSN` | the DSN        |
   | `SENTRY_ORG`             | the org slug   |
   | `SENTRY_PROJECT`         | `meetreadyv2`  |
   | `SENTRY_AUTH_TOKEN`      | the auth token |

4. **Redeploy.** The build log should show source maps being uploaded.
5. **Check it works, with no test route in the app:**
   1. Open <https://meetreadyv2.vercel.app>, then the browser's DevTools console.
   2. Run `setTimeout(() => { throw new Error("Sentry check") })`.
   3. Within a minute, Sentry → **Issues** shows "Sentry check", tagged `production`, with the page URL and a
      readable stack trace.
   4. Resolve the issue afterwards.

**What's never sent:** cookies, IP addresses, request bodies, guest emails, database query values, and the manage
token in `/booking/…` URLs. See `src/lib/monitoring.ts` and the Day 13 doc.

**Local development sends nothing,** because there's no DSN in `.env.local`.

## 11. Rate limiting (Upstash Redis), added on Day 14

Without this step the limits still work, but per server instance only (a warning says so in the function logs).

1. Vercel → the `meetreadyv2` project → **Storage** → **Create Database** → **Upstash for Redis** (from the
   Marketplace).
   - **Region:** US East (N. Virginia), `us-east-1`: the same place as the functions and Neon, so a limit check
     costs a few milliseconds.
   - **Plan:** Free.
   - **Connect it** to `meetreadyv2` for **Production and Preview**. Keep the default variable names (no custom
     prefix).
2. Check Settings → Environment Variables now has `KV_REST_API_URL` and `KV_REST_API_TOKEN`. The app reads those
   (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`). The other ones the integration adds (`KV_URL`,
   `REDIS_URL`, the read-only token) aren't used. **The token is a secret.**
3. **Redeploy** production.
4. **Check it works** (PowerShell; this blocks your own IP from the slots API for about a minute). **Start it just
   after a clock minute begins (:00 seconds):**

   ```powershell
   1..61 | % { curl.exe -s -o NUL -w "%{http_code}`n" "https://meetreadyv2.vercel.app/api/slots?username=x&slug=y&from=bad&to=bad" } | Group-Object
   ```

   Expect 60 × `400` (bad parameters, on purpose: no database work) and 1 × `429`. Then Upstash's **Data Browser**
   shows keys like `meetready:production:slots:…`: hashes, never an IP.

   **Why the timing matters (found on 12 Nov):** from Bangladesh the 61 requests took 31 s. Started mid-minute,
   they split across two windows (keys ending `…959` and `…960`; the second held 22). The sliding window weights
   the previous window by how much of it is still inside the last 60 s, so the total stayed around 53, under 60,
   and every request got `400`. Started at :00, all 61 land in one window and the 61st gets `429`. Alternatively,
   run `1..150`.

**Previews share the database** but not the counters: keys are prefixed with the environment.

## 12. Google Calendar, added on Day 15

No new environment variables: it uses the same Google OAuth client as sign-in, and the same Redis as rate limiting.
The new table (`calendar_connections`, migration 0005) is created by the build, like every migration.

1. **Turn on the API:** Google Cloud Console → the same project → **APIs & Services → Library** → search **Google
   Calendar API** → **Enable**. Without this, every call answers 403 and the app shows "access was removed".
2. **Declare the permissions:** Google Auth Platform → **Data Access** → **Add or remove scopes** → add these two
   (paste them in "Manually add scopes") → **Update** → **Save**:
   - `https://www.googleapis.com/auth/calendar.freebusy`
   - `https://www.googleapis.com/auth/calendar.events`
3. **Add yourself as a test user:** Google Auth Platform → **Audience** → **Test users** → **Add users** →
   `sakifazwad18@gmail.com` → **Save**.
   - **Why:** while the app's publishing status is **Testing**, only listed test users can grant the calendar
     permissions. Anyone else gets "Access blocked: … has not completed the Google verification process … can
     only be accessed by developer-approved testers", `Error 403: access_denied` (found on 13 Nov).
   - Sign-in isn't affected: in Testing, Google still lets ANY account sign in when an app asks only for name,
     email and picture.
   - **The catch:** in Testing, a test user's calendar access expires after 7 days. Step 13 (publishing) removes
     that.
4. **Nothing to change in Credentials:** the consent screen comes back through the same redirect URI as sign-in.
5. **Deploy** (push Day 15). The migration runs first in the build; the log still ends with `[migrate] up to date`.
6. **Connect it:** <https://meetreadyv2.vercel.app/dashboard/availability> → **Connect Google Calendar**.
   - As a test user, Google may still show "Google hasn't verified this app": click **Continue**.
   - **Leave both permissions ticked.** If one is unticked, the page says so and nothing is connected.
   - Back on the page: "Google Calendar connected".
7. **Check it works:**
   1. In Google Calendar, add an event tomorrow during your working hours, e.g. 10:00–11:00.
   2. Open your booking page in a private window. Within a minute, the times that overlap it are gone.
   3. Delete the event: within a minute, they're back.

**Previews can't connect a calendar,** for the same reason they can't sign in with Google (step 6).

## 13. Publish the app (privacy policy and terms), added after Day 15

Until this step the app is in **Testing**: calendar access works for test users only and expires every 7 days
(the Availability card then says "New bookings are paused" with **Reconnect**). Publishing fixes both.

1. **Deploy** the commit with `/privacy` and `/terms`, and open both pages to check they load.
2. Google Auth Platform → **Branding** → **App domain**:
   - **Application home page:** `https://meetreadyv2.vercel.app`
   - **Application privacy policy link:** `https://meetreadyv2.vercel.app/privacy`
   - **Application terms of service link:** `https://meetreadyv2.vercel.app/terms`
   - **Authorized domains:** `meetreadyv2.vercel.app` (already there). → **Save**.
   - **Don't upload a logo.** The page says a logo means the app must be submitted for verification first.
3. **Audience** → **Publish app** → confirm. The status should say **In production**.
4. **Connect the calendar once more** (Availability → Disconnect, then Connect). Access granted while the app
   was in Testing may still carry its 7-day expiry; a fresh consent after publishing starts clean.

**After publishing (unverified):** any Google account can connect a calendar, after Google's "Google hasn't
verified this app" warning (**Advanced → Go to …**), and at most 100 accounts ever can grant the calendar
permissions. Sign-in has no warning and no cap. Removing the warning and the cap needs Google's verification
(backlog).

## 14. Bookings in your Google Calendar, added on Day 16

Nothing to set up: the "add events" permission was granted with step 12, and migration 0006 runs in the build.

1. **Deploy** (push Day 16).
2. **Check it works:**
   1. Make sure one event type uses **Google Meet** as its location (Event types → edit).
   2. Book it yourself from a private window, with your own email.
   3. In Google Calendar: the meeting is there ("… with <your name>"), with a **Join with Google Meet** button.
      There should be **one** copy, not two.
   4. The guest email has the same Meet link. Your host email has no `.ics` (the event is already in your
      calendar).
   5. Open the booking link from the guest email → **Reschedule** → the event moves in Google Calendar, same Meet
      link. **Cancel** → it disappears.
3. **If a booking shows "Not in Google Calendar"** on the Bookings page: Google refused or didn't answer. Click
   **Retry**. If Retry fails too, check the Availability card (a lost connection shows there) and Sentry
   (`area: calendar-sync`).

## 15. Background jobs and reminders (Inngest), added on Day 17

Without this step everything still works, but jobs run inline: no automatic retries and no reminders. Sentry gets a
warning that says so.

1. Vercel → the `meetreadyv2` project → **Integrations** → browse the Marketplace → **Inngest** → **Install**.
   - **Plan:** Free.
   - **Connect it** to `meetreadyv2`. It creates your Inngest account, adds `INNGEST_EVENT_KEY` and
     `INNGEST_SIGNING_KEY` to the project, and tells Inngest about the app after every deploy.
   - (Without the integration: sign up at inngest.com, copy both keys from the dashboard into Vercel by hand, and
     after each deploy use **Apps → Sync app** with `https://meetreadyv2.vercel.app/api/inngest`.)
2. **Settings → Environment Variables:**
   - keep both Inngest keys for **Production only** (edit each, untick Preview and Development). **Both are
     secrets.**
   - add `INNGEST_SERVE_ORIGIN` = `https://meetreadyv2.vercel.app`, **Production only**.
   - **Why Production only:** previews then run jobs inline, like local dev. They send no real email anyway (no
     Resend key there), and Vercel's preview protection would block Inngest from calling them.
   - **Why `INNGEST_SERVE_ORIGIN` (found on 14 Nov):** without it, the integration tells Inngest the deployment's
     own URL (`meetready-git-main-….vercel.app`). Vercel's Deployment Protection puts a login in front of those
     generated URLs, so the sync failed with "We could not reach your URL". The production domain isn't
     protected. Opening `/api/inngest` in a browser answers `{"message":"Unauthorized"}`: expected, SDK v4 only
     answers requests Inngest has signed.
3. **Deploy** (push Day 17). Migration 0007 runs first in the build.
4. **Inngest dashboard → Apps:** `meetready` with 5 functions (`booking-changed`, `calendar-sync`, `calendar-backfill`,
   `reminder-sweep`, `reminder-send`), each with its failure handler (7 since Day 26: step 18.2). `reminder-sweep` shows a
   run every 15 minutes, normally with nothing to do.
5. **Check it works** (with your own email: Resend's test sender only reaches you):
   1. **Emails through the queue:** book yourself about 2 hours ahead. The emails arrive as before. Inngest →
      **Runs** → `booking-changed`: three steps (`calendar`, `email-guest`, `email-host`), all green.
   2. **A reminder:** within 15 minutes of the "one hour before" moment, a `reminder-send` run appears, sleeping.
      At one hour before the meeting, the reminder arrives: "Starts in 1 hour", with the Meet link and the
      reschedule/cancel button.
   3. **Backfill:** Availability → **Disconnect** Google Calendar → book yourself → **Connect** again. Within a
      minute the booking is in Google Calendar (runs: `calendar-backfill`, then one `calendar-sync`).
6. **If a run fails,** Inngest shows which step and its error (scrubbed: no guest data). The final failure also
   reaches Sentry, tagged `booking-emails`, `calendar-sync`, `calendar-backfill` or `reminders`.

## 16. AI meeting briefs (Groq), added on Day 18

Without this step everything still works: bookings just have no brief.

1. **Groq account (free, no card):** <https://console.groq.com> → sign up with Google.
2. **Zero Data Retention, before anything else:** <https://console.groq.com/settings/data-controls> → turn on
   **Zero Data Retention** → save.
   - **Why first:** the privacy page says MeetReady asks Groq not to keep guests' notes and answers. That has to be
     true from the first brief. Without it, Groq may log requests for up to 30 days for troubleshooting.
3. **API key:** <https://console.groq.com/keys> → **Create API Key** → name it `meetreadyv2-production` → copy it.
   It's shown once. **It's a secret.**
4. **Vercel → Settings → Environment Variables:** add `GROQ_API_KEY` = the key, **Production only**.
   - **Why Production only:** previews then have no AI, like local dev and the tests: nothing spends the free
     quota except real bookings.
   - `AI_MODEL` isn't needed: the default is `openai/gpt-oss-120b`.
   - **Never add `GROQ_BASE_URL` on Vercel** (Day 20). It exists only so the E2E tests can point the app at a fake
     Groq. Set in Production, guests' messages and notes would go to whatever address it holds.
5. **Deploy** (push Day 18). Migration 0008 runs first in the build.
6. **Check it works:**
   1. From a private window, book yourself on `/sakifazwad18/intro`, with your own email, and type in **Notes**:
      "We're a small startup hiring two React developers. I'd like to talk about your availability and rates."
   2. **Guest email:** arrives as usual. No brief in it.
   3. **Host email:** a **Brief** box above the notes: "Written by AI from …'s answers", a summary, an agenda, maybe
      "To prepare".
   4. **Dashboard → Bookings:** the same Brief box on that booking.
   5. **Inngest → Runs → `booking-changed`:** a `brief` step, output `"written"`, before `email-host`.
   6. **Book once more with no notes:** no Brief box, and the `brief` step says `"no_content"` (no AI call).
   7. **Neon → SQL Editor (`production`):**
      ```sql
      select feature, outcome, input_tokens, output_tokens, duration_ms, created_at
      from ai_calls order by created_at desc limit 5;
      ```
      One `meeting_brief` row with `outcome = ok`, a few hundred tokens each way, a few seconds.
7. **Evals, once, on your laptop:** put the same key in `.env.local` as `GROQ_API_KEY`, then `npm run eval`.
   Expect 14 passed (6 brief + 8 booking assistant, since Day 19); it prints each brief and each search the model
   made. About 30 Groq requests in all. Run it again before changing a prompt or `AI_MODEL`.
8. **If a brief is missing:** Inngest → the run's `brief` step says why (`limited` = our daily budget, `ai_off` = no
   key in Production, `failed` = the model failed; Sentry has it, tagged `ai-brief`). The `ai_calls` table shows
   every call's outcome.
9. **Booking assistant (since Day 20): check it once after deploying.** Same key, nothing to set up. Check on the
   production address: previews have no box, because the key is Production only (step 16.4).
   1. From a private window, open `/sakifazwad18/intro`. The **Tell us when suits you** box is above the daylight
      band. (No box = no `GROQ_API_KEY` in Production.)
   2. Type "next Tuesday afternoon" → **Find times**. After a few seconds: a short reply, "Reply written by AI",
      and up to three times on Tuesday between 12:00 and 17:00 on your clock.
   3. Click one: the calendar moves to that day and the time is selected in the grid. Press **Continue**: the
      normal form. (No need to book.)
   4. Click the **×** at the end of the box (**Clear**): the text, the reply and the suggested times go, the band
      moves back up, and the time you picked stays selected. **Escape** in the box does the same.
   5. Type "Wednesday 10am, I'm in London" → the times say **In London time**; clicking one switches **Times
      shown in** to London.
   6. **Neon → SQL Editor (`production`):**
      ```sql
      select feature, outcome, input_tokens, duration_ms from ai_calls order by created_at desc limit 3;
      ```
      One `booking_assistant` row per request, `outcome = ok`, a couple of thousand input tokens.
   7. **If it says "The assistant can't answer right now":** Sentry, tag `ai-assistant`. A burst of requests can
      hit Groq's free limit (8,000 tokens a minute): wait a minute. The times grid works either way.

## 17. AI assistants (MCP server), added on Day 21

Nothing to set in Vercel: MeetReady is its own OAuth server (Better Auth), and assistants identify themselves with
a Client ID Metadata Document, so there's no client to create by hand. Without this step everything else works.

1. **Before deploying, check two usernames are free** (they're now reserved: `/oauth` is the consent page).
   Neon → SQL Editor (`production`):
   ```sql
   select username from "user" where username in ('oauth', 'mcp');
   ```
   Expect no rows. (If one exists, that profile would stop being reachable: tell me before deploying.)
2. **Deploy** (push Day 21). Migration 0009 runs first in the build: 8 new tables (`oauth_*`, `jwks`), nothing
   changed in existing ones.
3. **Check discovery** in a browser:
   - <https://meetreadyv2.vercel.app/.well-known/oauth-protected-resource/api/mcp>: JSON with
     `"resource": "https://meetreadyv2.vercel.app/api/mcp"`.
   - <https://meetreadyv2.vercel.app/.well-known/oauth-authorization-server/api/auth>:
     `"client_id_metadata_document_supported": true`, and **no** `registration_endpoint`.
4. **Connect Claude** (the free plan allows one custom connector):
   1. claude.ai → **Customize** (or Settings) → **Connectors** → **+** → **Add custom connector**. Name `MeetReady`,
      URL `https://meetreadyv2.vercel.app/api/mcp`. Leave the advanced OAuth fields empty → **Add** → **Connect**.
   2. A MeetReady tab opens: log in with Google if asked. The consent page says "Claude wants to use your MeetReady
      account" and **Requested by claude.ai** (or Anthropic's domain), with three things it may do → **Allow**.
   3. Back in Claude, the connector shows as connected, with 4 tools.
5. **Try it** (Claude asks before using each tool the first time):
   - "What meeting types do I have on MeetReady?"
   - "When am I free for an intro call next Tuesday afternoon?" (times on your clock, Dhaka)
   - "What's coming up this week?" then "Tell me more about the first one."
   - **Booking (since Day 22; migration 0010 runs in the build):** "Book an intro call with Test Guest at
     sakifazwad18@gmail.com on <a free weekday> at <a free time>." Claude should tell you what it will book and ask
     before using `book_meeting` (Claude.ai can't show MeetReady's own confirm form yet; Claude Code can). Use your
     own address as the guest: Resend's test sender only reaches you. You get two emails: "Scheduled: Intro call
     with Sakif Azwad" (the guest's, "Sakif scheduled a meeting with you", with Reschedule or cancel) and "Booked
     through Claude: …" (yours). **Dashboard → Bookings** shows "Booked by you through Claude". Cancel it there
     afterwards.
   - **Moving and cancelling (since Day 24; migration 0011 runs in the build).** First **refresh the connector**
     (see "Claude says MeetReady has no tool for…" below), then a **new chat**: Claude should list 7 tools. Book a test
     meeting with yourself as the guest (as above), then:
     1. "Move my intro call with Test Guest to <another free time>." Claude should search with the booking's id,
        tell you the old and new times, and ask before `reschedule_booking`. Two emails: the guest's
        "Rescheduled: …" ("Sakif moved your meeting", with Reschedule or cancel) and yours, "Moved through Claude:
        …". Your Google Calendar event moves too. **Bookings** shows "Moved by you through Claude".
     2. "Cancel it, the reason is a clash." Claude asks first. Two emails: "Cancelled: …" to the guest ("Sakif
        cancelled your meeting", reason "a clash") and "Cancelled through Claude: …" to you. The Google event is
        removed. **Bookings → Cancelled** shows "Cancelled by you through Claude: …".
     3. Ask Claude to cancel it again: it says it's already cancelled, and no new email arrives.
6. **Dashboard → Connected apps** (called "AI assistants" until Day 33): Claude is listed, "Can read, book and change bookings". **Disconnect** → confirm. Ask Claude
   something again: it fails or asks you to reconnect. Reconnect it (step 4.1 → Connect).
7. **Neon → SQL Editor (`production`):**
   ```sql
   select client_id, name, created_at from oauth_client;
   ```
   Claude's `client_id` is an `https://` URL: it used CIMD, as intended.
8. **If Claude can't connect:**
   - **Vercel → Logs**, filter `/api/auth/oauth2` and `/api/mcp`: the error says which step failed.
   - **"invalid_target"**: the token's resource didn't match. `BETTER_AUTH_URL` must be the production domain.
   - **Claude never reaches the consent page, and the log shows no CIMD fetch:** Claude fell back to Dynamic
     Client Registration, which is off. Set `MCP_ALLOW_DCR` = `1` for **Production** → redeploy → connect again.
     Such a connection is read-only (self-registered clients get the read scope only). Tell me: we'd rather fix it.
   - Sentry, tag `mcp`, for errors inside a tool.
   - **"Too many bookings for now":** 20 bookings a day per host through assistants, and 3 an hour per guest inbox
     (`LIMITS` in `src/server/rate-limit/limits.ts`). **"Too many changes for now":** 20 cancels and moves a day per
     host, plus the same 3 emails an hour per guest inbox.
9. **ChatGPT (optional, if your plan has developer mode):** Settings → Apps → Advanced settings → **Developer
   mode** on → **Create** → URL `https://meetreadyv2.vercel.app/api/mcp`, authentication **OAuth** → the same
   consent page. OpenAI's docs disagree on which plans can use it; skip this if you don't see the option.

## 18. Webhooks, added on Day 26

Nothing to set in Vercel. About 20 minutes. You need: the live site signed in as yourself, a second browser tab for
webhook.site, Node on your laptop (for 18.5), and your own email as the guest (Resend's test sender only reaches
you).

**Never set `WEBHOOK_ALLOW_PRIVATE` on Vercel.** It exists only so the E2E tests can reach a fake receiver on
127.0.0.1; set in Production, it would turn off the SSRF protection.

### 18.1 Deploy

1. Push Day 26 (`npm install` first locally: new dependency `undici`).
2. Vercel → **Deployments** → the new production build → **Building** log. Look for the migration line:

   ```
   [migrate] up to date (ep-....us-east-1.aws.neon.tech)
   ```

   Migration 0013 ran just before it: two new tables, `webhook_endpoints` and `webhook_deliveries`. Nothing in
   existing tables changed.

3. Wait until the deployment says **Ready**.

### 18.2 Check Inngest picked up the two new functions

1. Inngest → **Functions** (Production). **Scroll to the bottom**: the list is sorted by name.
2. Expect **14 rows**: 7 functions, each listed with its own `(failure)` handler. The four new rows:

   | Function name               | Trigger                   |
   | --------------------------- | ------------------------- |
   | `webhook-cleanup`           | `23 3 * * *` (cron)       |
   | `webhook-cleanup (failure)` | `inngest/function.failed` |
   | `webhook-deliver`           | `webhook/deliver`         |
   | `webhook-deliver (failure)` | `inngest/function.failed` |

3. **If they're missing:** Inngest → **Apps** → `meetready` → **Sync app** (URL, if asked:
   `https://meetreadyv2.vercel.app/api/inngest`), then reload Functions. "We could not reach your URL" → step 15.2.

### 18.3 Get a test receiver

1. Open <https://webhook.site> in a new tab. It creates a receiver for you.
2. Copy **Your unique URL**, e.g. `https://webhook.site/1b2c3d4e-…`. Keep this tab open: every request MeetReady
   sends appears in its left column.
3. It answers **200** by default. Leave it that way for now (18.8 changes it on purpose).

### 18.4 Add the endpoint

1. <https://meetreadyv2.vercel.app/dashboard> → click your name/avatar at the top right (the **account menu**) →
   **Webhooks**.
2. **Add an endpoint** card:
   - **Endpoint URL:** paste the webhook.site URL.
   - **Events:** leave **Booked**, **Moved** and **Cancelled** ticked.
   - Click **Add endpoint**. The button says **Checking…** for a moment (the server looks the name up in DNS and
     checks every address is public).
3. A box appears: **"Signing secret: copy it now, it won't be shown again."** Click **Copy secret** and paste it
   somewhere safe for 18.5 (a text file outside the repo). It looks like `whsec_` + 44 characters.
   **Don't commit it.** Then click **Done**.
4. Under **Endpoints** you now see the URL and "Sends: Booked, Moved, Cancelled. Added <date, time>."

### 18.5 Send a test and check its signature

1. On the endpoint, click **Send test**. The text under the buttons says "Test event sent. Its result appears
   below in a moment."
2. **webhook.site tab:** a new **POST** appears. Check:
   - **Headers:** `webhook-id` (`msg_…`), `webhook-timestamp` (a 10-digit number), `webhook-signature`
     (`v1,…`), `content-type: application/json`, `user-agent: MeetReady-Webhooks/1.0`.
   - **Raw Content:** `{"type":"ping","timestamp":"…","data":{"message":"…"}}`.
3. **MeetReady tab:** reload the page. Under **Recent deliveries**: **Test** to webhook.site, badge
   **Delivered (200)**. The endpoint's badge says **Last: Delivered**. (While Inngest is still sending, the badge
   says **Sending**; reload again.)
4. **Inngest → Runs:** a `webhook-deliver` run, **Completed**, one step `deliver`. (Bookings also show a
   `webhooks` step inside their `booking-changed` run: that's where the deliveries are queued.)
5. **Check the signature yourself** (this is what a receiver does). Create `check-webhook.mjs` on your Desktop,
   **not in the repo**:

   ```js
   import { createHmac } from "node:crypto";

   // Paste from webhook.site (Headers and Raw Content) and from 18.4.
   const secret = "whsec_PASTE";
   const id = "PASTE webhook-id";
   const timestamp = "PASTE webhook-timestamp";
   const signatureHeader = "PASTE the whole webhook-signature value";
   const body = String.raw`PASTE the Raw Content exactly`;

   const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
   const expected = "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
   const valid = signatureHeader.split(" ").includes(expected);
   const age = Math.round(Date.now() / 1000 - Number(timestamp));
   console.log({ valid, ageSeconds: age });
   ```

   Run `node check-webhook.mjs` from the Desktop. Expect **`valid: true`**. `ageSeconds` is how old the request
   is: a real receiver also rejects anything over 300 (a replay), which is why this script only prints it.

6. **Tamper with it:** change one character inside `body` (e.g. `ping` to `pinG`) and run it again. It prints
   **`valid: false`**. Change it back.

### 18.6 Real booking events

1. **Booked:** open your booking page in a private window (`/sakifazwad18/intro`), book a time, with your own
   email as the guest, and type in **Notes**: `This note must not be in the webhook.`
   - webhook.site: a POST with `"type":"booking.created"`. In `data`: `startsAt`/`endsAt` (UTC),
     `"timeZone":"Asia/Dhaka"`, `meetingType` (`intro`), `guest` with your name, email and timezone,
     `"changedBy":"guest"`, `"throughAssistant":false`, and `meetUrl` if the type uses Google Meet.
   - **Search the body for your note: it must not be there** (nor any answers). That's the privacy rule.
   - MeetReady → Webhooks → reload: **Booked**, **Delivered (200)**. Open **What was sent**: the same JSON and
     its `webhook-id`.
2. **Moved:** Dashboard → **Bookings** → **Upcoming** → that booking → **Move** → pick another day and time →
   **Continue** → **Confirm new time**. webhook.site:
   `"type":"booking.rescheduled"`, the new `startsAt`, **`previousStartsAt`** = the old one, `"changedBy":"host"`.
3. **Cancelled:** **Bookings** → that booking → **Cancel** → **Cancel meeting**. webhook.site:
   `"type":"booking.cancelled"`, `"status":"cancelled"`, `"changedBy":"host"`, and no cancellation reason.
4. The three requests have **different** `webhook-id`s (one per event).

### 18.7 Rotate the secret

1. On the endpoint: **Rotate secret** → "Make a new secret?" → **Rotate secret**.
2. A new secret is shown once with "The old secret keeps signing too for 24 hours…". Copy it, then **Done**.
3. The endpoint now says "The old secret also signs until <tomorrow's date, time>."
4. **Send test**. webhook.site: `webhook-signature` now holds **two** values separated by a space
   (`v1,… v1,…`).
5. Run `check-webhook.mjs` with the new request's values, once with the **old** secret and once with the **new**
   one: both print `valid: true`. That's the zero-downtime part: a receiver can switch secrets any time in those 24
   hours.

### 18.8 A failing receiver, retries and Retry (optional, about 5 minutes)

1. webhook.site → **Edit** (top right) → **Default status code** `500` → **Save**.
2. MeetReady → **Send test**. Reload after a few seconds: the delivery shows **Sending (500)** with "N tries"
   and the endpoint shows **Last: Sending**. Inngest → Runs → `webhook-deliver` is **Running**: a failed try,
   then a wait before the next one (the gaps grow: seconds, then minutes).
3. webhook.site → **Edit** → back to `200` → **Save**. At the next try (within a few minutes) the delivery
   becomes **Delivered (200)** by itself, "2 tries" or more. In webhook.site every try has the **same**
   `webhook-id` and body, and a new timestamp and signature.
4. **Retry button:** it only appears on a **Failed** delivery, which needs all 8 retries to fail (hours) or a
   reply that isn't retried. Quick way: **Edit** → status `400` → **Send test** → reload: **Failed (400)**, 1 try,
   with a **Retry** button (4xx means "your request is wrong", so it isn't retried). Set the status back to
   `200`, click **Retry**, reload: **Delivered (200)**, same `webhook-id` as the failed one.

### 18.9 The URL checks (SSRF protection)

On **Add an endpoint**, try each URL; nothing is saved and the form shows the message:

| URL                                 | Message                                      |
| ----------------------------------- | -------------------------------------------- |
| `http://webhook.site/x`             | Use an https:// URL.                         |
| `https://localhost/x`               | Use a public address, not a local name.      |
| `https://169.254.169.254/latest/`   | That address is on a private network.        |
| `https://192.168.0.1/x`             | That address is on a private network.        |
| `https://user:pass@webhook.site/x`  | Don't put a username or password in the URL. |
| `https://webhook.site:8443/x`       | Use the standard https port (443).           |
| `https://no-such-host-mr.example/x` | "no-such-host-mr.example" couldn't be found. |

`169.254.169.254` is the cloud metadata address: the classic SSRF target. The same address check also runs on
every delivery, at connect time, so a name that later points at a private address is refused then too.

### 18.10 Clean up

1. On the endpoint: **Delete** → **Delete endpoint**. Its deliveries go with it. (webhook.site URLs are public:
   anyone with the link sees what arrived.)
2. Delete `check-webhook.mjs` and the saved secrets.
3. **Optional, Neon → SQL Editor (`production`):**

   ```sql
   select count(*) from webhook_endpoints;
   select count(*) from webhook_deliveries;
   ```

   Both 0 after the delete. In future, `webhook-cleanup` (daily, 03:23 UTC) deletes deliveries older than 30 days.

### 18.11 If something goes wrong

- **"Add endpoint" refuses webhook.site:** the message says why (table in 18.9). "couldn't be found" for a real
  site usually means a typo in the URL.
- **Deliveries stay "Sending" for more than a minute, and Inngest shows no `webhook-deliver` run:** the functions
  aren't synced (18.2.3).
- **"Too many sends for now":** Send test and Retry share a limit of 20 per 10 minutes. Wait.
- **"The signing secret can't be read. Rotate it on the Webhooks page."** `BETTER_AUTH_SECRET` changed since the
  endpoint was added (the secret is encrypted with a key derived from it). Rotate, or delete and add again.
- **`valid: false` in 18.5 with the right secret:** the body wasn't copied exactly. Use webhook.site's **Raw
  Content** (not the formatted view), and copy the headers without extra spaces.
- **Sentry, tag `webhooks`:** only unexpected errors. A receiver answering 500 is normal and isn't reported.

## 19. Theme switcher, added on Day 26 (Part B)

Nothing to set up: no migration, no variable. About 2 minutes after the deploy is **Ready**.

1. **Landing page footer:** open <https://meetreadyv2.vercel.app> and scroll to the bottom. Under the columns, on
   the right: three buttons, **System**, **Light** and **Dark**, with **System** marked. Click **Dark**: the whole page turns dark at once.
2. **No flash:** reload the page (Ctrl+Shift+R). It comes up dark from the first frame, with no white blink first.
   (That's the script in `<head>`: the choice lives in the browser, so the server can't render it.)
3. **Beats the device:** with **Dark** chosen, switch Windows to light mode (Settings → Personalization →
   Colors → **Light**): the site stays dark. Click **System**: it follows Windows again, and changes by itself
   when you switch Windows back.
4. **Dashboard:** click your avatar (account menu): a **Theme** group with the same three options, the current
   one marked with a dot. Pick one: the page changes and the menu stays open.
5. **Booking page:** open `/sakifazwad18/intro` in the same browser: it uses the same choice. At the bottom, next to
   "Scheduling by MeetReady", a small sun-and-moon button opens the same three options.
6. **Phone (optional):** in Chrome on Android, choose **Dark**: the browser's toolbar turns dark navy too.

**If a page shows the wrong theme:** the choice is per browser (and per site address: a preview URL has its
own). Clear it with **System**, or DevTools → Application → Local Storage → delete `theme`.

## 20. Booking widget for other websites, added on Day 27

Nothing to set up: no migration, no variable, no new service. About 5 minutes after the deploy is **Ready**.

1. **Headers:** open <https://meetreadyv2.vercel.app/embed/sakifazwad18/intro>. The booking calendar shows with
   no page background (white or your browser's default) and no header. DevTools → Network → click the page's
   request → Response Headers: `content-security-policy: frame-ancestors *` and **no** `x-frame-options`. Then the
   same for `/sakifazwad18/intro`: `frame-ancestors 'none'` and `x-frame-options: DENY`.
2. **The snippet:** Dashboard → **Event types** → **Embed** on Intro call. Check the code points at
   `https://meetreadyv2.vercel.app/embed.js`. Click **Copy code** on the **Inline** tab.
3. **On another site:** open <https://codepen.io/pen/> (no account needed), paste the code into the **HTML** panel.
   The calendar appears in the preview and fits its height: no scrollbar inside it.
4. **Popup:** in the dialog, switch to **Popup**, **Copy code**, replace the HTML panel's contents. Click **Book a
   meeting** in the preview: the calendar opens over the page. Click into the calendar and press **Escape**: it
   closes. (CodePen's preview is itself a frame, so this also shows nested frames work.)
5. **A booking (optional):** book a time through the popup with your own email. Then in the HTML panel, add:
   `<script>document.addEventListener("meetready:booked", e => alert(JSON.stringify(e.detail)))</script>`
   and book again: the alert shows the type and times, no name or email. Cancel both from the emails.
6. **Your portfolio:** add either snippet (for React/Next.js, see `docs/embed.md`), deploy, and book once from
   there. Then send the URL to put in the README.

**If the calendar doesn't appear:** DevTools → Console on the page with the snippet. `Refused to frame` means the
headers in step 1 are wrong (redeploy); `MeetReady: …` means a typo in `username/slug`; a blocked
`embed.js` means an ad blocker or the site's CSP (`docs/embed.md`).

## 21. Teams and invite links, added on Day 28

Nothing to set in Vercel. About 10 minutes. A second Google account helps (any personal Gmail); without one,
steps 4–5 can be skipped.

1. **Before deploying, check three usernames are free** (they're now reserved). Neon → SQL Editor
   (`production`):
   ```sql
   select username from "user" where username in ('invite', 'team', 'teams');
   ```
   Expect no rows. (If one exists, that profile would stop being reachable: tell me before deploying.)
2. **Deploy** (push Day 28). Migration 0014 runs first in the build: three new tables (`teams`, `team_members`,
   `team_invites`), nothing changed in existing ones. The log ends with `[migrate] up to date`.
3. **Create a team:** dashboard → your avatar (account menu) → **Teams** → **Create a team**. Type a name: the
   address under it follows (e.g. `acme-sales`). **Create team** opens the team's page: you, with **Owner**, and
   "1 of 20".
4. **Invite (second Google account):** **Create an invite link** → **Copy link**. Open a **private window**, paste
   the link: the login page says "You've been invited to join a team". Sign in with the second account. If it's
   new to MeetReady, pick a username: you come back to the invite. It says "Sakif Azwad invited you to join …".
   Press **Join**: the team's page, "You're a member", 2 people.
5. **Single use:** in the same private window, open the same link again: "You're already in …". (A third account
   would see "This invite link has ended".) In your normal window, reload the team: the second account is listed
   with a **Remove** button, and "Links not used yet" is gone.
6. **Revoke:** make another link, then **Revoke** it. Open it: "This invite link was cancelled".
7. **Only a hash is stored.** Neon → SQL Editor (`production`):
   ```sql
   select token_hash, expires_at, used_at, revoked_at from team_invites order by created_at desc limit 3;
   ```
   `token_hash` is 64 hex characters, never the token in your link.
8. **Clean up (optional):** **Remove** the second account (or **Leave team** in its window), then **Delete team**.

**If the invite page says "This invite link doesn't work":** the link was cut short when pasted (it ends in 43
characters after `/invite/`). Make a new one.

## 22. Collective team event types, added on Day 29

Nothing to set in Vercel. About 10 minutes. You need the team from step 21 with your second Google account in it
(or invite it now).

1. **Deploy** (push Day 29). Migration 0015 runs first in the build: two new tables (`booking_hosts`,
   `event_type_hosts`), three triggers, two new columns on `event_types`. Every existing booking gets its row in
   `booking_hosts`. The log ends with `[migrate] up to date`.
2. **Check the backfill.** Neon → SQL Editor (`production`):
   ```sql
   select (select count(*) from bookings) as bookings, (select count(*) from booking_hosts) as host_rows;
   ```
   The two numbers are equal (before any team meeting exists).
3. **Different hours for the second account (to see the intersection):** in its window, **Availability** → set
   its timezone to e.g. **London** and Mon–Fri 9–5 → Save. Your own stays Dhaka 9–5. Together you overlap only
   3–5 PM Dhaka time.
4. **Create a team event type:** your account → **Teams** → the team → **New team event type**. Title `Team intro`;
   under **Hosts** both of you are ticked, you marked "(organizer)". **Create event type**. The team page lists it
   with **Copy link** (`/team/{team}/team-intro`).
5. **Book it as a guest:** in a private window open `https://meetreadyv2.vercel.app/team/{team}`, then **Team
   intro**. The panel on the left shows both clocks (Dhaka and London), and a weekday offers only 3:00–4:30 PM
   (in Dhaka). Book one with your own email.
6. **Both hosts are blocked:** still in the private window, open the second account's own booking page
   (`/{its username}/…`) for that day: the time you booked is gone, though the meeting is on YOUR dashboard.
7. **Emails:** your inbox gets the guest's email ("with {you} and {second account}") and the host's email. The
   second account's host email can't be sent: Resend's test sender only reaches your own address until the domain
   day. Since the Day 29 fix, that's expected and harmless: Inngest → **Runs** → the `booking-changed` run is
   **Completed**, its `email-cohosts` step says `{ "sent": 0, "rejected": 1 }`, and Sentry gets one issue tagged
   `booking-emails` ("validation_error: You can only send testing emails…"). Before the fix, the step retried for
   about 5 minutes and the run **Failed** (Day 29 story 5).
8. **Cancel:** open the link in the guest email. Only **Cancel** is offered ("This is a team meeting…"); moving
   one comes on Day 30. Cancel it: the time is back on both pages.
9. **The database:** Neon → SQL Editor (`production`):
   ```sql
   select b.status, bh.host_id, bh.active from booking_hosts bh join bookings b on b.id = bh.booking_id
   order by b.created_at desc limit 2;
   ```
   Two rows for the team meeting (one per host), both `active = false` after the cancel.

**If the team page says "No meetings available":** the event type is off, or no host is still in the team (someone
who leaves stops hosting). Edit it and tick a host.

## 23. Team meetings for every host, added on Day 30

Nothing to set in Vercel. About 15 minutes. You need step 22's team, `Team intro`, the second Google account in its
own window, and your Google Calendar connected (step 14). The real Google is the point here: CI only has a fake one.

1. **Deploy** (push Day 30). Migration 0016 adds one column, `bookings.changed_by_host_id`. The log ends with
   `[migrate] up to date`.
2. **The band speaks for everyone:** in a private window open `/team/{team}/team-intro` and pick a weekday. Under
   the band: "Everyone is working 3–5 PM your time." (on your clock), at the top right "Hosts in Dhaka and
   London". Drag along the band: the badge says "Everyone is working" or "Not everyone is working" (before
   Day 30 it said "Outside Acme's working hours" with only your clock).
3. **Book it** with your own email. In **your** Google Calendar: one event, "Team intro with …", with the second
   account listed as a guest and a Meet link.
4. **The co-host's invitation comes from Google:** the second account's Gmail gets Google's invitation (from you,
   through Google Calendar), and the event is in its calendar too. This works without a domain: Google sends it,
   not Resend. (MeetReady's own email to it is still refused by Resend's test sender, as in step 22.)
5. **The co-host's dashboard:** in the second account's window, **Bookings**: "Team intro with …", a line "{team},
   with {you}", and **Move** / **Cancel**. **Insights** counts it (after it has happened), and the dashboard's
   "Coming up" lists it.
6. **The guest moves it:** open the link in the guest email → **Reschedule** (it's offered for team meetings now) →
   pick another shared time → **Confirm new time**. Your Google event moves; the second account gets Google's
   "Updated invitation".
7. **The co-host moves it:** in the second account's window, **Bookings** → **Move** → another time → **Confirm
   new time**. Your inbox: the guest email says "{second account} moved your meeting", and your own email says
   "{second account} moved your meeting with …". Your **Bookings** page says "Moved by {second account}".
8. **The database:** Neon → SQL Editor (`production`):
   ```sql
   select b.starts_at, b.rescheduled_by, b.changed_by_host_id, bh.host_id, bh.starts_at as host_row_starts_at
   from bookings b join booking_hosts bh on bh.booking_id = b.id order by b.created_at desc limit 2;
   ```
   Two rows (one per host), both host rows at the booking's time, `rescheduled_by = host` and `changed_by_host_id`
   = the second account's id.
9. **Cancel** it from either window: Google removes the event from both calendars and emails the co-host the
   cancellation.

**Team meetings booked before Day 30** (step 22's) are in your calendar without the co-host invited: Google is told
about co-hosts only when it creates the event. Cancel them and book again to try this step.

## 24. Round-robin team event types, added on Day 31

Nothing to set in Vercel, no migration. About 10 minutes, with step 22's team and the second account (London 9–5).

1. **Deploy** (push Day 31). The log ends with `[migrate] up to date` (nothing new to run).
2. **Create one:** your account → **Teams** → the team → **New team event type**. Title `Demo`. Under **Hosts**,
   **Who's in each meeting** → **One of them, shared fairly**; both of you ticked, and no "(organizer)" mark.
   **Create event type**. The team page shows "with one of {you}, {second account}, shared fairly" and "Last 30
   days: {you} 0, {second} 0".
3. **The guest's view:** in a private window open `/team/{team}/demo`. The panel says "With: One of {you} or {second
   account}" (no clocks per host). A weekday offers 9:00 AM to 10:30 PM Dhaka time (yours from 9, theirs until 11
   PM; the late ones fold under "later"), and the band says "Someone on the team is working 9 AM–11 PM your time."
4. **Book 3:00 PM** (both of you work then) with your own email: "You're booked with {you}" (a tie goes to the
   first on the host list). In **another** private window, book **the same 3:00 PM**: "You're booked with {second
   account}". The time is then gone for a third guest.
5. **Each meeting is one person's:** your **Bookings** has the first; the second account's has the other. Your
   Google Calendar has only yours (no guests invited). The team page now says "Last 30 days: {you} 1, {second} 1".
6. **Turns:** book one more when both of you work (e.g. 4:00 PM). With 1 each, it goes to whoever was assigned
   longest ago: {you}, who got the first 3:00 PM.
7. **Moving keeps the host:** open the link in the guest email of {second account}'s meeting → **Reschedule**: only
   their times are offered (no 9 AM Dhaka). Move it; it stays theirs.
8. **The database:** Neon → SQL Editor (`production`):
   ```sql
   select b.host_id, count(bh.*) as host_rows from bookings b join booking_hosts bh on bh.booking_id = b.id
   join event_types et on et.id = b.event_type_id where et.team_kind = 'round_robin' group by b.id, b.host_id;
   ```
   One host row per booking, and the `host_id`s alternate.

## 25. The booking assistant on team pages, added on Day 32

Nothing to set in Vercel, no migration. About 5 minutes, with step 22's collective `Team intro` and step 24's
round-robin `Demo`. The box only shows where `GROQ_API_KEY` is set (production).

1. **Deploy** (push Day 32).
2. **Collective:** in a private window open `/team/{team}/team-intro`. The **Tell us when suits you** box is there
   now. Type "next Thursday afternoon" → **Find times**. The suggestions are all between 3:00 and 4:30 PM Dhaka
   time (when both of you work), and the note says "The times are the team's real free times."
3. **Round-robin:** open `/team/{team}/demo`, type "Friday morning, can it be with {second account}?". The reply
   should say it can't choose who they meet, and the suggestions can include 9 AM Dhaka (your hours only).
4. **The log and the budget:** Neon → SQL Editor (`production`):
   ```sql
   select feature, host_id, outcome, input_tokens from ai_calls order by created_at desc limit 2;
   ```
   Two `booking_assistant` rows with `host_id` null. Upstash's **Data Browser** has a
   `meetready:production:ai_assistant_team:…` key (hashed), not a new `ai_assistant_host` one.
5. **Evals, on your laptop:** `npm run eval`. Expect 16 passed (6 brief, 10 booking assistant: 2 new for teams).

## 26. The REST API for the mobile app, added on Day 33

Nothing to set in Vercel. One migration (0017), which registers the mobile app as an OAuth client and the API as a
resource. About 10 minutes; step 5 needs [Bruno](https://www.usebruno.com) (optional). Guide: `docs/api.md`.

1. **Deploy** (push Day 33). The build log runs migration 0017 and ends with `[migrate] up to date`.
2. **The client and its link:** Neon → SQL Editor (`production`):
   ```sql
   select client_id, name, redirect_uris, token_endpoint_auth_method, require_pkce
   from oauth_client where client_id = 'meetready-mobile';
   select client_id, resource_id from oauth_client_resource where client_id = 'meetready-mobile';
   ```
   One client (`none`, `true`, redirect `io.github.sakifazwad.meetready:/oauth/callback`) and one link, to
   `urn:meetready:api` only.
3. **The contract:** open `https://meetreadyv2.vercel.app/api/v1/openapi.json`. JSON, with
   `servers: [{ url: "https://meetreadyv2.vercel.app/api/v1" }]`.
4. **Signed out:** in a terminal (PowerShell: `curl.exe`):
   ```
   curl -i https://meetreadyv2.vercel.app/api/v1/me
   ```
   `401`, `content-type: application/problem+json`, `www-authenticate: Bearer realm="MeetReady"`, and
   `"code":"missing_token"`.
5. **Signed in, with Bruno:** Open Collection → the repo's `bruno/` folder → environment **Production** → send **Me**.
   Bruno's window: sign in with Google → the consent page says **"MeetReady's own app, for your phone."** → **Allow**.
   `200` with your profile. Send **Bookings this week** (your bookings, UTC times) and **Booking**.
6. **Connected apps:** the dashboard lists **MeetReady app (on your phone)**. **Disconnect** it, then send **Me**
   again in Bruno: `401` with "This app was disconnected". Clear the OAuth2 credentials in the collection's
   **Auth** tab before signing in again (the saved refresh token is revoked).
7. **Claude is unaffected:** ask Claude something that uses MeetReady ("what's on my calendar this week?"). It still
   works: its MCP tokens are a different resource.

## 27. Push notifications (Firebase Cloud Messaging), added on Day 36

One secret in Vercel and one migration (0018, the `push_devices` table). Firebase project `meetready-513906` (the
same Google Cloud project as sign-in), Android app `io.github.sakifazwad.meetready` registered, its
`google-services.json` committed in `mobile/android/app/`. About 15 minutes.

1. **A service account that can only send notifications** (least privilege: Firebase's own "Admin SDK" account can
   do far more). [Google Cloud console](https://console.cloud.google.com) → project `meetready-513906` →
   **IAM & Admin → Service accounts → Create service account**. Name `meetready-push` → **Create and continue**.
   On the second page, **Grant this service account access to project**: **Select a role** → _Firebase Cloud
   Messaging API Admin_ → **Continue** → **Done**. (Not the **Description** box on the first page: that's a label
   and grants nothing. Day 36 story 11.)
   **Check it:** **IAM & Admin → IAM** lists `meetready-push@meetready-513906.iam.gserviceaccount.com` with exactly
   that role. Not listed = no role (IAM only shows accounts that have one): **Grant access** there and add it.
2. **Its key:** open `meetready-push` → **Keys → Add key → Create new key → JSON**. A `.json` file downloads. It is a
   password: never commit it or paste it in a chat. As one line of base64, on the clipboard (PowerShell):
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\meetready-513906-XXXX.json")) | Set-Clipboard
   ```
3. **Vercel** → Settings → Environment Variables → `FCM_SERVICE_ACCOUNT` = (paste), **Production** only,
   **Sensitive**. Then delete the downloaded file: a new key can be made any time, and an old one revoked in the
   same **Keys** tab.
4. **Deploy** (push Day 36). The build log runs migration 0018. A malformed key fails at startup with "FCM_SERVICE_ACCOUNT
   isn't JSON…" or "…is missing project_id…" in the function logs, not on the first booking.
5. **The phone:** install the APK from CI (`mobile/README.md`), sign in. The agenda shows **Get a notification when
   someone books…** → **Turn on** → Android asks → **Allow**. Neon → SQL Editor (`production`):
   ```sql
   select install_id, client_id, length(fid), updated_at from push_devices;
   ```
   One row, client `meetready-mobile`.
6. **A booking:** in a private window, book your own page with your own email. Within seconds the phone shows
   **New booking: {type}** / "{name}, {day}, {time}" on your clock. Tap it: the app opens on that booking.
7. **While the app is open:** book again. No system notification; a snackbar at the bottom with **View**, and the
   agenda refreshes.
8. **Your own change:** cancel one of them in the app. The guest gets the email; your phone gets no notification
   (it was you).
9. **Sign out** in the app: the row is gone (run the query again). Sign in again, **Turn on** isn't needed (Android
   remembers): the row is back. **Disconnect** the app on the dashboard: the row is gone at once.

If no notification arrives: Inngest → the run of `booking-changed` → the `push` step's output. `"off"` = the key
isn't set (step 3; redeploy after setting it). `{ sent: 0 }` with no devices = step 5's row is missing.
`{ rejected: 1 }` = Sentry has "FCM refused a notification: CODE" (since Day 38 with Google's reason after it):
`PERMISSION_DENIED: IAM_PERMISSION_DENIED` means the role in step 1 is missing; `PERMISSION_DENIED:
SERVICE_DISABLED` means the Firebase Cloud Messaging API is off in the project (APIs & Services → Library →
enable it); `SENDER_ID_MISMATCH` means the key is from another Firebase project than `google-services.json`. Phone
side: Settings → Apps → MeetReady → Notifications must be on, and battery saver can delay notifications by minutes.

**Restrict the app's Firebase API key (added on Day 38).** `google-services.json` holds an API key (GitHub's secret
scanning flags it as a "Google API Key"). It ships inside every APK by design and only identifies the project; the
secret that sends notifications is step 2's service account key. Restrict it so only MeetReady's own signed app can
use it:

1. The two SHA-1 fingerprints (PowerShell; `keytool` comes with Android Studio):
   ```powershell
   $kt = "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe"
   & $kt -list -v -keystore "$HOME\meetready-upload.jks" -alias upload
   & $kt -list -v -keystore "$HOME\.android\debug.keystore" -alias androiddebugkey -storepass android
   ```
   The **SHA1:** line of each: the upload key signs releases and CI builds, the debug key `flutter run`.
2. [Google Cloud console](https://console.cloud.google.com) → project `meetready-513906` → **APIs & Services →
   Credentials** → **Android key (auto created by Firebase)** → **Application restrictions: Android apps** → **Add**
   `io.github.sakifazwad.meetready` with the upload SHA-1, and again with the debug SHA-1. Leave **API restrictions**
   as Firebase set them (removing one can break registration). **Save**; it applies within minutes.
3. Book yourself once: the notification still arrives. (If it doesn't: set Application restrictions back to
   **None** and check the SHA-1s.)
4. GitHub → **Security** → the secret-scanning alert → **Close as: Won't fix**, with the reason: public by design,
   restricted to the app's package and signing certificates, the real secret is in Vercel.

## 28. Releasing the Android app, added on Day 37

A tag `mobile-vX.Y.Z` publishes the signed APK as a GitHub Release (`.github/workflows/mobile.yml`, job
`release`). One setting first, then the tag. About 25 minutes, most of it waiting for the build.

1. **Immutable releases** (once): GitHub → the repo → **Settings → General** → scroll to **Releases** → tick
   **Enable release immutability**. From then on a published release's files can't be changed or added to, its tag
   can't be moved or deleted, and GitHub signs a release attestation. It covers releases published after it's on,
   so do it before the first tag. **Why:** a download page people install from must not be swappable later, by
   anyone who gets push access or by a mistake of ours.
2. **Nothing else to set:** the job asks for `contents: write`, `id-token: write` and `attestations: write` itself,
   and uses the same signing secrets as every CI APK (Day 35). Attestations are free on public repositories.
3. **The screenshots, before the commit** (the README points at them, so committing them together means it never
   shows a broken image): `docs/day-37.md`, "Taking the screenshots". Any installed build of the app works.
4. **Push Day 37** with the four `docs/images/app-*` files and wait for **CI** and **Mobile** to go green. Mobile
   builds an APK on `main` too (`pubspec.yaml` changed): version 1.0.0, but not a release.
5. **Tag the green commit and push the tag** (PowerShell, in the repo):
   ```powershell
   git checkout main; git pull
   git tag -a mobile-v1.0.0 -m "MeetReady for Android 1.0.0"
   git push origin mobile-v1.0.0
   ```
   An annotated tag (`-a`) records who tagged and when. Push only the tag: `git push --tags` would push every
   local tag.
6. **Watch it:** Actions → **Mobile** → the run named after the tag: `check` (it first checks the tag against
   `pubspec.yaml` and `mobile/CHANGELOG.md`: a mismatch fails here within seconds) → `apk` → `release`.
7. **The release page:** <https://github.com/SakifAzwad/MeetReady-V2/releases/latest>. Title **MeetReady for
   Android 1.0.0**, the changelog, install notes, two files (`meetready-1.0.0.apk` and its `.sha256`), and the
   **Latest** and **Immutable** labels.
8. **Check it the way a stranger would** (needs the GitHub CLI: `winget install GitHub.cli`, then `gh auth login`):
   ```powershell
   gh release download mobile-v1.0.0 -R SakifAzwad/MeetReady-V2 -D $HOME\Downloads\mr
   cd $HOME\Downloads\mr
   (Get-FileHash meetready-1.0.0.apk).Hash          # = the SHA-256 in the notes (Get-FileHash prints capitals)
   gh attestation verify meetready-1.0.0.apk -R SakifAzwad/MeetReady-V2
   gh release verify-asset mobile-v1.0.0 meetready-1.0.0.apk -R SakifAzwad/MeetReady-V2
   ```
   `attestation verify` says which workflow and commit built it; `verify-asset` that it's the file published.
   The certificate fingerprint in the notes must match your upload key's:
   `keytool -list -v -keystore $HOME\meetready-upload.jks -alias upload` → **SHA256**.
9. **Install it on the phone from the release page,** in the phone's browser. It installs over the CI build (same
   key, higher version code) and keeps you signed in. Settings → Apps → MeetReady shows version **1.0.0**.
10. **The landing page:** <https://meetreadyv2.vercel.app> → **Get the Android app** (under "MeetReady on your
    phone", and in the FAQ) opens the release. The smoke test after each deploy checks the link.

**The next release:** change `version:` in `mobile/pubspec.yaml` (1.0.1 for fixes, 1.1.0 for features), add a
`## 1.0.1` section at the top of `mobile/CHANGELOG.md`, push, wait for green, then steps 5–9 with the new tag.

**If the tag was wrong:** before a release is published (the run failed), delete the tag and tag again:
`git push --delete origin mobile-v1.0.0` and `git tag -d mobile-v1.0.0`. After it's published, an immutable
release's tag can't be deleted or reused: fix it in the next version instead.

## 29. Moving bookings over the API, added on Day 39

Nothing to set: no migration, no environment variable. The app's Move screen (Day 42) uses it; until then, check it
with Bruno (`docs/api.md`, "Trying it with Bruno"). About 5 minutes.

1. **Deploy** (push Day 39). The booking page's free times now come from the same function as the API's, so first
   open `/sakifazwad18/intro` in a private window: the times show as before.
2. **A test booking:** book yourself on `/sakifazwad18/intro`, with your own email, a day or two ahead.
3. **Bruno**, environment **Production**: **Bookings this week** (keeps its id), then **Free times**: `200`, a list
   of `slots` that includes the booking's own time; **Move booking**: `200`, the booking at the first free time.
4. **What follows:** your inbox gets "Rescheduled: …" ("Sakif moved your meeting", from the guest side); your Google
   Calendar event moves. No notification on your phone (you moved it yourself).
5. **Send Move booking again:** `200`, and no second email.
6. Cancel the test booking.

## 30. The voice assistant, added on Day 40

Nothing to set: it uses the same `GROQ_API_KEY` (Production only, step 16, so previews have no voice card).
Migration 0019 (`ai_calls.audio_seconds`, one nullable column) runs in the build. Optional: `AI_VOICE_MODEL`
(default `openai/gpt-oss-20b`); set it to `openai/gpt-oss-120b` only if `npm run eval` says the smaller model
plans badly. About 10 minutes.

1. **Before deploying, run the evals on your laptop:** record the three clips listed in
   `src/server/ai/voice-clips/README.md` into that folder, then `npm run eval`. The voice evals print what the model
   did; all of them should pass on `gpt-oss-20b`.
2. **Deploy** (push Day 40). Open <https://meetreadyv2.vercel.app/dashboard>: a **Voice assistant** card under your
   booking link.
3. **The microphone:** DevTools → Network → the dashboard document → Response Headers: `Permissions-Policy` has
   `microphone=(self)`. On `/embed/…` it stays `microphone=()`.
4. **A question:** hold the mic, say "What do I have this week?", let go. The browser asks for the microphone the
   first time (allow it). You hear and see an answer; nothing changes.
5. **A move:** book yourself on `/sakifazwad18/intro` (your own email, a day or two ahead), then say "Move my
   meeting with <your name> to <a day> at <an hour inside your working hours>". Check what's on screen (You said,
   From, To), then **Confirm move**: "Done…", the week view updates, your inbox gets "Rescheduled: …" from the guest
   side, and your Google Calendar event moves.
6. **Not now:** say "Cancel that meeting", then **Not now**: nothing changes, no email.
7. **The cost log** (Neon SQL editor): `select feature, model, outcome, audio_seconds, input_tokens, duration_ms
from ai_calls where feature like 'voice%' order by created_at desc limit 6;` One `voice_transcription` row
   (Whisper, seconds of audio) and one `voice_command` row (the planner, tokens) per command. No text.

## Afterwards: how a change ships

1. Push a branch → CI runs (unit + E2E) → Vercel builds a **preview** on its own database branch → try it.
2. Merge to `main` → Vercel builds **production**: migrations run first, then the build → the smoke test checks the
   live site.

**Migrations must be additive** (add a column, never rename or drop in the same deploy). Old code serves requests
until the new build goes live, and it must still work against the new schema. A rename takes two deploys: add
the new column and write to both; later, drop the old one.

## If something goes wrong

- **Build fails at `[migrate]`:** read the SQL error in the log. Nothing changed, because the migration runs in a
  transaction.
- **Google says `redirect_uri_mismatch`:** the URL in step 6 doesn't exactly match the domain (check `https`, and
  no trailing slash).
- **"Access blocked: app not verified" or "not a test user":** step 6.2, publish the app.
- **The site works, but emails never arrive:** step 7. The test sender only reaches your own address.
- **A guest says "Too many attempts":** it clears by itself (at most an hour for the email limit). To clear it
  now: Upstash → Data Browser → delete the `meetready:production:…` keys. They're hashed, so delete by limit name.
- **Function logs say "rate limits are per instance only":** step 11's variables are missing for that
  environment.
- **The step 11 check gives 61 × `400`:** if Upstash shows `meetready:production:slots:…` keys, Redis works and
  the run crossed a minute boundary; restart it at :00. With no keys, see the line above, or check that the
  production deploy includes the Day 14 commit.
- **Sentry shows "Rate limit store timed out" or a Redis error:** Upstash is slow or down. Bookings still work
  (limits fail open); check Upstash's status page.
- **The Availability page says "New bookings are paused":** Google Calendar didn't answer, or access was
  removed. "Didn't answer" clears by itself; "access was removed" needs **Reconnect** (or **Disconnect** to take
  bookings without the calendar). Check step 12.1 first: a disabled Calendar API also looks like lost access.
- **No reminders, and Sentry says "Inngest isn't configured":** step 15's keys are missing for Production. Emails
  and calendar writes still work (inline, without retries).
- **Inngest's sync says "We could not reach your URL"** and shows a `…-git-main-….vercel.app` address:
  `INNGEST_SERVE_ORIGIN` is missing (step 15.2). Add it, redeploy, or sync by hand: Apps → Sync new app →
  `https://meetreadyv2.vercel.app/api/inngest`.
- **Inngest shows the app as out of sync or its runs fail with 401:** the signing key in Vercel doesn't match the
  Inngest environment. Redeploy (the integration syncs again), or Apps → Sync app.
- **Bookings have no AI brief:** see step 16.8. `ai_off` means `GROQ_API_KEY` isn't set for Production.
- **Claude says MeetReady has no tool for something a new deploy added** (e.g. "there's no tool for creating a
  booking" after Day 22): Claude keeps the tool list from when the connector was connected; only the instructions
  are re-read. Connectors → MeetReady → refresh its tools, or Disconnect and Connect; check the new tool is enabled;
  then start a new chat. The server can't announce new tools: it's stateless and never pushes. Day 24 also added a
  field to `find_free_times` (`bookingId`); it's optional, so a stale tool list still works until you refresh.
- **An AI assistant can't connect, or stops working:** step 17.8. A host who disconnected it on the dashboard
  has to connect it again.
- **No "Tell us when suits you" box on the booking page:** `GROQ_API_KEY` isn't set for this environment (previews
  never have it). **"The assistant can't answer right now":** step 16.9.7.
- **Roll back:** Vercel → Deployments → an earlier good one → **Promote to Production**. A rollback doesn't undo
  a migration, which is another reason migrations stay additive.
