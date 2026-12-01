import { z } from "zod";
import { API_PATH, MAX_RANGE_DAYS, MOBILE_CLIENT } from "@/lib/api";
import { MCP_SCOPES, SCOPE_DESCRIPTIONS } from "@/lib/mcp";
import { requestSchemas, responseSchemas } from "./schemas";

/*
 * The API's contract as an OpenAPI 3.1 document (Day 33), served at
 * /api/v1/openapi.json. The schemas aren't written twice: they're the Zod
 * schemas the routes use (schemas.ts), turned into JSON Schema by Zod itself.
 * OpenAPI 3.1 uses JSON Schema 2020-12 as is, which is what Zod 4 emits, so no
 * converter library. openapi.test.ts checks every route is described here and
 * that real responses match their schemas.
 */

type JsonSchema = Record<string, unknown>;

/** Zod's export, tidied for OpenAPI: no per-schema `$schema`/`$id`, no regex next to a `format`. */
function tidy(schema: unknown, { open }: { open: boolean }): unknown {
  if (Array.isArray(schema)) return schema.map((s) => tidy(s, { open }));
  if (!schema || typeof schema !== "object") return schema;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "$id") continue;
    if (key === "pattern" && "format" in schema) continue; // "date-time" says it; the regex is noise
    // Responses may gain fields later (that's not a breaking change), so they don't forbid extra ones.
    if (key === "additionalProperties" && value === false && open) continue;
    out[key] = tidy(value, { open });
  }
  return out;
}

function components(registry: typeof responseSchemas, io: "input" | "output", open: boolean) {
  const { schemas } = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    io,
    uri: (id) => `#/components/schemas/${id}`,
  });
  return tidy(schemas, { open }) as Record<string, JsonSchema>;
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
const json = (id: string) => ({ "application/json": { schema: ref(id) } });
const problemResponse = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: ref("Problem") } },
});

/** Every operation can fail these ways. */
const COMMON_ERRORS = {
  "401": { $ref: "#/components/responses/Unauthorized" },
  "429": { $ref: "#/components/responses/RateLimited" },
};

const bookingId = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
  description: "The booking's id. Another host's booking answers 404, like a made-up id.",
};

/** Day 36: made by the app once per install and kept in its secure storage. */
const installId = {
  name: "installId",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
  description: "A random UUID the app makes once per install.",
};

/** Operations that change a booking: write scope; 403 without it. */
const writeOp = (operationId: string, summary: string, description: string, extra: JsonSchema = {}) => ({
  operationId,
  summary,
  description,
  security: [{ oauth: [MCP_SCOPES.write] }],
  parameters: [bookingId],
  ...extra,
  responses: {
    "200": { description: "The booking, as it is now.", content: json("Booking") },
    ...COMMON_ERRORS,
    "403": { $ref: "#/components/responses/Forbidden" },
    "404": { $ref: "#/components/responses/NotFound" },
    "409": problemResponse("The booking can't be changed this way now (code not_changeable)."),
  },
});

export function openApiDocument(appUrl: string) {
  const read = [{ oauth: [MCP_SCOPES.read] }];
  return {
    openapi: "3.1.0",
    info: {
      title: "MeetReady API",
      version: "1.0.0",
      description: [
        "The host's own data: their meeting types and bookings, for the MeetReady mobile app, and its phones for push notifications.",
        "Sign in with OAuth 2.1 (authorization code + PKCE, a public client, no secret) and ask for",
        "`resource=urn:meetready:api`: tokens for any other resource are refused here.",
        "Times are UTC (ISO 8601); show them on the host's clock (`timeZone` from /me).",
        "Errors are RFC 9457 problem details with a stable `code`.",
      ].join(" "),
    },
    servers: [{ url: `${appUrl}${API_PATH}` }],
    security: read,
    paths: {
      "/me": {
        get: {
          operationId: "getMe",
          summary: "The signed-in host",
          responses: { "200": { description: "The host.", content: json("Me") }, ...COMMON_ERRORS },
        },
      },
      "/event-types": {
        get: {
          operationId: "listEventTypes",
          summary: "The host's own meeting types",
          description: "Personal meeting types only, like the MCP tools; team meetings appear in bookings.",
          responses: {
            "200": { description: "Their meeting types.", content: json("EventTypeList") },
            ...COMMON_ERRORS,
          },
        },
      },
      "/bookings": {
        get: {
          operationId: "listBookings",
          summary: "Bookings in a time range",
          description: `Every booking the host is a host of (team meetings included) that overlaps [from, to), cancelled ones too, in start order. At most ${MAX_RANGE_DAYS} days per request.`,
          parameters: ["from", "to"].map((name) => ({
            name,
            in: "query",
            required: true,
            schema: { type: "string", format: "date-time" },
            description: name === "from" ? "Start (inclusive), with an offset." : "End (exclusive).",
          })),
          responses: {
            "200": { description: "The bookings.", content: json("BookingList") },
            "400": problemResponse("A missing or invalid range (code invalid_request, with `errors`)."),
            ...COMMON_ERRORS,
          },
        },
      },
      "/bookings/{id}": {
        get: {
          operationId: "getBooking",
          summary: "One booking, in full",
          description: "With the guest's notes and answers, and the AI brief when there is one.",
          parameters: [bookingId],
          responses: {
            "200": { description: "The booking.", content: json("Booking") },
            ...COMMON_ERRORS,
            "404": { $ref: "#/components/responses/NotFound" },
          },
        },
      },
      "/bookings/{id}/cancel": {
        post: writeOp(
          "cancelBooking",
          "Cancel a booking",
          "The guest gets an email (with the reason, if given) and the Google Calendar event is removed. Safe to repeat: a booking that's already cancelled answers 200 as it is.",
          {
            requestBody: {
              required: false,
              content: { "application/json": { schema: ref("CancelRequest") } },
            },
          },
        ),
      },
      "/bookings/{id}/no-show": {
        put: writeOp(
          "markNoShow",
          "Mark that the guest didn't show up",
          "Only for a confirmed meeting that has ended. No email: it's the host's own note. Idempotent.",
        ),
        delete: writeOp("clearNoShow", "Remove the no-show mark", "Idempotent, like the mark."),
      },
      "/devices/{installId}": {
        put: {
          operationId: "putDevice",
          summary: "Get push notifications on this phone",
          description:
            "Registers this install of the app for push notifications about the host's bookings (made, moved or cancelled by someone else), or updates its Firebase Installation ID (FID) after it changed. Idempotent. A FID registered before by another install or account moves here: a phone notifies whoever signed in on it last.",
          parameters: [installId],
          requestBody: { required: true, content: { "application/json": { schema: ref("DeviceRequest") } } },
          responses: {
            "200": { description: "Registered.", content: json("Device") },
            "400": problemResponse(
              "A bad install id or a missing FID (code invalid_request, with `errors`).",
            ),
            ...COMMON_ERRORS,
          },
        },
        delete: {
          operationId: "deleteDevice",
          summary: "Stop push notifications on this phone",
          description:
            "At sign-out. Idempotent: 204 whether or not it was registered (another account's install id changes nothing). Disconnecting the app on the dashboard removes its phones too.",
          parameters: [installId],
          responses: {
            "204": { description: "Not registered (any more)." },
            "400": problemResponse("The install id isn't a UUID (code invalid_request)."),
            ...COMMON_ERRORS,
          },
        },
      },
    },
    components: {
      schemas: {
        ...components(responseSchemas, "output", true),
        ...components(requestSchemas, "input", false),
      },
      responses: {
        Unauthorized: problemResponse(
          "No token (missing_token), or one that's invalid, expired, for another API, or for an app the host disconnected (invalid_token). Refresh, or sign in again.",
        ),
        Forbidden: problemResponse("The token lacks the scope this needs (insufficient_scope)."),
        NotFound: problemResponse("No such booking for this host (not_found)."),
        RateLimited: problemResponse("Too many requests (rate_limited). Wait `Retry-After` seconds."),
      },
      securitySchemes: {
        oauth: {
          type: "oauth2",
          description: `Public client \`${MOBILE_CLIENT.id}\`, PKCE (S256), \`resource=urn:meetready:api\`. Add \`offline_access\` for a refresh token; refresh tokens rotate and each works once.`,
          flows: {
            authorizationCode: {
              authorizationUrl: `${appUrl}/api/auth/oauth2/authorize`,
              tokenUrl: `${appUrl}/api/auth/oauth2/token`,
              refreshUrl: `${appUrl}/api/auth/oauth2/token`,
              scopes: Object.fromEntries(
                [MCP_SCOPES.read, MCP_SCOPES.write, "offline_access"].map((s) => [s, SCOPE_DESCRIPTIONS[s]!]),
              ),
            },
          },
        },
      },
    },
  };
}
