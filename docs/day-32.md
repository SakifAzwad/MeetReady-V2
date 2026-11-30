# Day 32: The booking assistant on team pages

**Result:**

- **"Tell us when suits you" works on a team's page.** A guest types "Thursday afternoon" and gets up to three
  real free times: for a collective event type, times when every host is free; for round-robin, times when any
  host is. Picking one selects it in the team's grid, as on a host's page.
- **The search is the team page's own:** the assistant's tool now calls the same `getBookingCalendar` as
  `/api/slots`, with every host's Google busy times. Collective needs all of them (one unreadable calendar = "try
  again in a minute"); round-robin leaves an unreadable host out (Day 31).
- **The model is told the team's name and kind, never its hosts' names**: "…with Acme Sales, a team. The meeting
  is with all of the team's hosts together…" or "…one of the team's hosts… You can't choose which host the guest
  meets." The note under the reply says "the team's real free times".
- **A team's page has its own budget:** `ai_assistant_team`, 200 requests a day per team, so a busy team page never
  spends its organizer's personal one. The per-IP and app-wide limits are unchanged. Team requests are logged in
  `ai_calls` with no host (`host_id` null).
- **Also:** the privacy page says a team page sends the team's name instead of a host's first name.
- **Tests:** 7 new unit tests (`ask-team.test.ts`: collective and round-robin suggestions, an unreadable calendar
  for each, the team's budget and the log, unknown teams, the request schema), 1 new E2E test on a team page
  (3 runs in a row), 2 new evals (16 in all). Full suites: 900 unit + 14 race, 58 E2E. Searching only the
  organizer's calendar fails two of the new tests (Story 1).
- **Setup:** no migration, nothing in Vercel. Runbook **step 25**, and `npm run eval` on your laptop (I can't call
  Groq from here: expect 16/16).

## 1. Decisions (Sakif's picks, from the options proposed)

### One search, shared with the page

Since Day 19 the assistant searched with its own few lines: one host's event type, one host's Google busy times.
That's why Day 29 turned it off on team pages (`assistant={false}`). Now `askAssistant` resolves the page like
every booking request (`resolveEventType`: a username or a team, exactly one) and searches through
`findSlots`, which does what `/api/slots` does for each kind:

| Page             | Google busy times                      | Free times                                          |
| ---------------- | -------------------------------------- | --------------------------------------------------- |
| A host's own     | the host's (`hostsBusyTimes`)          | `getBookingCalendar`                                |
| Collective team  | every host's, all needed (fail closed) | `getBookingCalendar`: everyone's hours intersected  |
| Round-robin team | each host's apart (`busyByHost`)       | `getBookingCalendar`: anyone's, unreadable left out |

The suggestions still come only from the tool's results (Day 19), so what the guest is offered is exactly what the
grid offers.

### What the model is told (option 2)

The event title and length, the team's name, and one line for the kind. No host names: they don't help find a time,
and the privacy page promises only what's needed goes to Groq. For round-robin one more line: the model can't
choose who the guest meets (assignment happens at booking, Day 31), and says so if asked (Story 2).

### The team's budget (option 1) and the log (option 3)

`limit` now takes `{ hostId }` or `{ teamId }`: a team page spends `ai_assistant_team`, keyed by the team's id.
`ai_calls` rows for team requests have `host_id` null: the table answers "what does this feature cost, and how
often does it fail", which still works. A `team_id` column (a migration) waits until someone needs cost per team.

### No switch per event type (option 4), two evals (option 5)

The box follows the same AI on/off switch as a host's page. The evals:

- **Collective:** "Thursday morning?" with a calendar that's only free 3–5 PM: the model must search Thursday, and
  the nearest shared times (afternoon) are shown, without it naming anyone.
- **Round-robin:** "Friday morning, and can it be with Grace?": it must still search Friday and must not promise
  Grace.

### Not built (backlog)

Embedding a team's page; booking a team meeting through MCP.

## 2. Likely interview questions

- **How do you keep an AI feature consistent with the rest of the app?** It doesn't compute anything of its own: its
  tool calls the same functions as the page's API, and what's shown comes from the tool's results, never the
  model's text. When the page learned about teams, the assistant had to share the search, not copy it.
- **What data goes to the model, and why?** Only what the task needs: the guest's message, their timezone, the
  meeting type, and the team's name. Host names would add nothing to finding a time.
- **How do you stop a model promising what the system can't do?** The prompt says what it can't do (choose the host,
  book), the evals check it doesn't, and the structure makes the promise harmless anyway: assignment happens at
  booking, whatever the reply said.
- **Why a separate budget per team?** Rate limits are about who pays when a page is hammered. A team page sharing
  its organizer's bucket would let one page switch off the other.

## 3. Stories (problems hit and how they were solved)

### 1. Two entry points, one search

**Problem:** the assistant has been off on team pages since Day 29 (`assistant={false}`), because its tool searched
with its own copy of the page's logic: `getPublicEventType` by username, one host's busy times, `getBookableSlots`.
Each time the page's search grew (collective on Day 29, round-robin on Day 31), the copy fell further behind.
Turned on as it was, it couldn't even find a team's event type (it looked them up by username); taught only that,
it would have searched with one host's Google busy times, while the page needs everyone's.

**What I did:** the tool now goes through one `findSlots` that mirrors `/api/slots` by kind (table above), over the
same `getBookingCalendar`. To check the test would notice the old behaviour, I made the collective search use the
organizer only: the tests for "only times when every host works" and "one calendar unreadable: nothing suggested"
both failed. Put back, they pass.

**Lesson:** when two features compute the same answer (the grid and the assistant), make them call the same code.
A copy is correct on the day it's written and drifts with every change after.

### 2. A guest asks for a particular person

**Problem (while writing the round-robin eval):** "Friday morning, and can it be with Grace?" On a round-robin page
the host is chosen when the guest books, and the model doesn't even know the hosts' names. A model trying to be
helpful might still say "Sure, Friday with Grace": a promise the system won't keep.

**What I did:** one instruction for round-robin pages ("You can't choose which host the guest meets: it's decided
when they book. If they ask for a particular person, say that…"), a unit test that it's in the prompt, and an eval
that the reply doesn't promise Grace while still searching Friday. The promise couldn't change the booking anyway:
assignment happens in `createBooking`.

**Lesson:** tell a model what it can't do, check it with an eval, and design so that a wrong reply can't cause a
wrong action. The prompt is the first guard, not the only one.

### 3. A test that pins the limits failed on purpose

**Problem:** `limits.test.ts` failed: "are the numbers from the plan". It compares `LIMITS` with a written-out
copy.

**What I did:** added `ai_assistant_team` to the copy. That's the test working: no limit changes without someone
writing the new number down twice and seeing it in review.

**Lesson:** for configuration that protects money or availability (AI budgets, rate limits), a test that pins the
values turns a silent change into a deliberate one.

## Next

Pick from the backlog. My suggestion: a public API with keys (Phase 3).
