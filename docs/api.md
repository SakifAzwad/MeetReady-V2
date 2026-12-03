# MeetReady REST API (v1)

The host's own data over HTTP: their meeting types and bookings, for the MeetReady mobile app (Day 33 on). The full
contract is the OpenAPI 3.1 document at **`/api/v1/openapi.json`**, built from the same Zod schemas the routes use.
A ready-made [Bruno](https://www.usebruno.com) collection is in [`bruno/`](../bruno).

## Signing in

OAuth 2.1, the same authorization server as the MCP server (Day 21):

| Setting             | Value                                                            |
| ------------------- | ---------------------------------------------------------------- |
| Client id           | `meetready-mobile` (public: no secret)                           |
| Redirect URI        | `io.github.sakifazwad.meetready:/oauth/callback`                 |
| Authorize           | `{origin}/api/auth/oauth2/authorize`                             |
| Token (and refresh) | `{origin}/api/auth/oauth2/token`                                 |
| PKCE                | required, `S256`                                                 |
| Scopes              | `bookings:read bookings:write offline_access`                    |
| Resource            | `urn:meetready:api` on the authorize, token AND refresh requests |

- **`resource` is required.** Without it the server still issues a token, but one for no API in particular, and
  every call here answers `401 invalid_token`. A token made for the MCP server (`resource={origin}/api/mcp`) is
  refused too, and the mobile client can't ask for one (`invalid_target`).
- **The host approves once**, on MeetReady's consent page ("MeetReady's own app, for your phone"). The app is then
  listed under **Connected apps** on the dashboard; **Disconnect** stops it at once, even with a token still in
  date, and revokes its refresh token.
- **Access tokens** are JWTs that last an hour. **Refresh tokens rotate and work once**: after a refresh, the old one
  is dead. Two refreshes sent at the same time means one of them fails and the app has to sign in again, so a
  client must let one refresh run at a time.

## Requests

Send `Authorization: Bearer <access token>`. Every answer is personal and marked `Cache-Control: no-store`. There
are no CORS headers on purpose: the API is for native apps, not for other websites' scripts.

| Method and path                                    | Scope            | What it does                                                           |
| -------------------------------------------------- | ---------------- | ---------------------------------------------------------------------- |
| `GET /api/v1/me`                                   | `bookings:read`  | The signed-in host, with `timeZone` (show every time on this clock)    |
| `GET /api/v1/event-types`                          | `bookings:read`  | The host's own meeting types (team ones show up in bookings)           |
| `GET /api/v1/bookings?from=…&to=…`                 | `bookings:read`  | Bookings overlapping `[from, to)`, cancelled ones too, at most 42 days |
| `GET /api/v1/bookings/{id}`                        | `bookings:read`  | One booking: notes, answers, AI brief, and `actions`                   |
| `POST /api/v1/bookings/{id}/cancel`                | `bookings:write` | Cancels; the guest is emailed. Body `{"reason": "…"}` is optional      |
| `GET /api/v1/bookings/{id}/free-times?from=…&to=…` | `bookings:read`  | Where it can move to (Day 39), at most 14 days per request             |
| `POST /api/v1/bookings/{id}/move`                  | `bookings:write` | Moves it (Day 39); the guest is emailed. Body `{"start": "…"}`         |
| `PUT /api/v1/bookings/{id}/no-show`                | `bookings:write` | Marks that the guest didn't show up (only after the meeting ends)      |
| `DELETE /api/v1/bookings/{id}/no-show`             | `bookings:write` | Removes the mark                                                       |
| `PUT /api/v1/devices/{installId}`                  | `bookings:read`  | Push notifications on this phone (Day 36). Body `{"fid": "…"}`         |
| `DELETE /api/v1/devices/{installId}`               | `bookings:read`  | No more notifications on this phone (sign-out). `204`                  |
| `GET /api/v1/openapi.json`                         | none             | The OpenAPI document                                                   |

**Conventions**

- **Times are UTC instants** in ISO 8601 (`2026-12-01T03:00:00.000Z`). `from` and `to` take any offset
  (`2026-12-01T00:00:00+06:00`); encode `+` as `%2B` in a URL, or send UTC (`Z`).
- **Lists are wrapped** (`{"bookings": [...], "truncated": false}`), so fields can be added without breaking
  anyone. Responses may gain fields in v1; they never lose or change one. A breaking change would be `/api/v2`.
- **Empty is `null`, not missing.**
- **`actions`** on a booking says what the host can do now (`cancel`, `move`, `markNoShow`): the server's rules, so
  the app doesn't keep its own copy of them.
- **Safe to repeat:** cancelling a cancelled booking answers `200` with the booking as it is; so does moving a
  booking to the time it already has (a retry after a lost answer: no second email); `PUT` and `DELETE` on the
  no-show are idempotent by definition.
- **Moving (Day 39):** ask `free-times` for a range (a week at a time), then `move` to one of its `slots[].start`.
  The free times are the booking page's own (the meeting type's hours, notice and buffers, every host of this
  meeting, their other meetings and Google Calendars, read from a cache up to a minute old), with the booking's own
  time freed. The move reads every host's Google Calendar live and refuses if it can't (`503`), then re-checks
  under the hosts' locks: a time taken meanwhile is `409 slot_unavailable`, so ask for free times again. The guest
  gets "{host} moved your meeting"; the other hosts of a team meeting get an email and a notification.
- **Devices (Day 36):** `installId` is a UUID the app makes once per install. Its Firebase Installation ID (FID,
  from firebase_messaging's `onRegistered`) goes in the body, never in the URL. A FID already registered under
  another install or account moves to this one (a phone
  notifies whoever signed in on it last). Disconnecting the app on the dashboard deletes its devices.
- **Rate limit:** 300 requests per 10 minutes per host, all their apps together. Over it: `429` with `Retry-After`.

## Errors

[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details, `Content-Type: application/problem+json`:

```json
{
  "type": "urn:meetready:problem:not_changeable",
  "title": "Can't change this booking now",
  "status": 409,
  "detail": "The meeting has started or is over.",
  "code": "not_changeable"
}
```

Switch on `code`; `detail` is for people and may change.

| Status | `code`                 | What to do                                                                    |
| ------ | ---------------------- | ----------------------------------------------------------------------------- |
| 400    | `invalid_request`      | Fix the input. `errors` lists each problem by `path`                          |
| 401    | `missing_token`        | Sign in                                                                       |
| 401    | `invalid_token`        | Refresh once; if that fails (or the app was disconnected), sign in again      |
| 403    | `insufficient_scope`   | The host didn't allow this; sign in again asking for the scope                |
| 404    | `not_found`            | No such booking for this host (another host's booking looks exactly the same) |
| 409    | `not_changeable`       | The booking can't be changed this way now (started, over, or cancelled)       |
| 409    | `slot_unavailable`     | Moving: that time isn't free (taken meanwhile, or outside the rules). Reload  |
| 503    | `calendar_unavailable` | Moving: a host's Google Calendar can't be read. Wait `Retry-After` seconds    |
| 429    | `rate_limited`         | Wait `Retry-After` seconds                                                    |
| 500    | `internal`             | Our side; it's been reported. Try again                                       |

401 and 403 also carry an [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750) `WWW-Authenticate` header
(`Bearer realm="MeetReady", error="invalid_token", …`), which standard OAuth libraries read.

## Trying it with Bruno

1. Install [Bruno](https://www.usebruno.com) and **Open Collection** → the repo's `bruno/` folder.
2. Pick an environment (top right): **Local** (`http://localhost:3000`, with `npm run dev`; run
   `npm run db:migrate` once first, so your dev database has the app's client) or **Production**.
3. Send **Me**. Bruno opens a window: sign in with Google, then **Allow**. Bruno catches the redirect to the app's
   address itself (nothing listens there) and keeps the tokens.
4. **Bookings this week** stores the first booking's id for **Booking**, **Cancel booking**, the no-show requests
   and **Free times** / **Move booking** (Day 39: Free times stores the first free time for Move). Cancel and Move
   really change the meeting and email the guest: use a test booking.
5. After **Disconnect** on the dashboard, Bruno's saved refresh token is dead: clear the OAuth2 credentials in the
   collection's **Auth** tab, then send again to sign in afresh.
