import type { z } from "zod";
import { MCP_SCOPES } from "@/lib/mcp";
import type { LimitResult } from "@/server/rate-limit/limits";
import {
  cancelBooking,
  deleteDevice,
  getBooking,
  getMe,
  listBookings,
  listFreeTimes,
  listMyEventTypes,
  moveBookingTo,
  putDevice,
  setBookingNoShow,
  type ApiDeps,
  type Outcome,
} from "./handlers";
import {
  bookingRangeSchema,
  cancelBodySchema,
  deviceBodySchema,
  freeTimesRangeSchema,
  installIdSchema,
  moveBodySchema,
  type ProblemCode,
} from "./schemas";
import type { ApiCaller } from "./types";
import type { Verifier } from "./verify";

/*
 * The HTTP side of the API (Day 33). Every route goes through `handle`, in this
 * order, and stops at the first "no":
 *
 *   1. the access token (verify.ts): who, for which app, for THIS API   → 401
 *   2. the host still allows this app (Disconnect is immediate; a JWT
 *      alone would stay valid until it expires, up to an hour)          → 401
 *   3. the scope this route needs (read, or write for changes)          → 403
 *   4. the host's rate limit (all their apps together)                  → 429
 *   5. the input (Zod), then the handler                          → 400 / 404 / 409 / 503
 *
 * Errors are RFC 9457 problem details with a stable `code` for the app to
 * switch on. Nothing is cached (`no-store`): every answer is personal. No CORS
 * headers on purpose: the app is native, and a browser page on another site
 * has no business calling this with someone's token.
 */

export type EndpointDeps = ApiDeps & {
  verify: Verifier;
  hasConsent: (userId: string, clientId: string) => Promise<boolean>;
  limit: (userId: string) => Promise<LimitResult>;
  report: (error: unknown) => void;
};

const STATUS: Record<ProblemCode, number> = {
  missing_token: 401,
  invalid_token: 401,
  insufficient_scope: 403,
  invalid_request: 400,
  not_found: 404,
  not_changeable: 409,
  slot_unavailable: 409,
  calendar_unavailable: 503,
  rate_limited: 429,
  internal: 500,
};

const TITLES: Record<ProblemCode, string> = {
  missing_token: "Not signed in",
  invalid_token: "Sign in again",
  insufficient_scope: "Not allowed",
  invalid_request: "Invalid request",
  not_found: "Not found",
  not_changeable: "Can't change this booking now",
  slot_unavailable: "That time isn't free",
  calendar_unavailable: "Calendar unavailable",
  rate_limited: "Too many requests",
  internal: "Something went wrong",
};

const NO_STORE = { "Cache-Control": "no-store" };

type Failure = { code: ProblemCode; detail: string; errors?: { path: string; message: string }[] };

export function problem(failure: Failure, headers: Record<string, string> = {}): Response {
  const { code, detail, errors } = failure;
  return new Response(
    JSON.stringify({
      type: `urn:meetready:problem:${code}`,
      title: TITLES[code],
      status: STATUS[code],
      detail,
      code,
      ...(errors ? { errors } : {}),
    }),
    {
      status: STATUS[code],
      headers: { "Content-Type": "application/problem+json", ...NO_STORE, ...headers },
    },
  );
}

/**
 * RFC 6750's challenge, so a standard OAuth client knows what to do: no error
 * when nothing was sent, `invalid_token` (refresh or sign in again), or
 * `insufficient_scope` with the scope it lacks.
 */
function challenge(params: Record<string, string>): Record<string, string> {
  const list = Object.entries({ realm: "MeetReady", ...params })
    .map(([k, v]) => `${k}="${v.replaceAll('"', "'")}"`)
    .join(", ");
  return { "WWW-Authenticate": `Bearer ${list}` };
}

type Scope = (typeof MCP_SCOPES)[keyof typeof MCP_SCOPES];
type Run<T> = (caller: ApiCaller, request: Request, params: Record<string, string>) => Promise<Outcome<T>>;
type RouteContext = { params: Promise<Record<string, string>> };

function handle<T>(deps: EndpointDeps, scope: Scope, run: Run<T>) {
  return async (request: Request, context?: RouteContext): Promise<Response> => {
    try {
      const verified = await deps.verify(request);
      if (!verified.ok) {
        const params: Record<string, string> =
          verified.error === "invalid_token"
            ? { error: "invalid_token", error_description: verified.detail }
            : {};
        return problem({ code: verified.error, detail: verified.detail }, challenge(params));
      }
      const { caller } = verified;
      if (!(await deps.hasConsent(caller.userId, caller.clientId))) {
        const detail = "This app was disconnected from MeetReady. Sign in again to reconnect it.";
        return problem(
          { code: "invalid_token", detail },
          challenge({ error: "invalid_token", error_description: detail }),
        );
      }
      if (!caller.scopes.has(scope)) {
        const detail = `This needs the ${scope} permission. Sign in again and allow it.`;
        return problem(
          { code: "insufficient_scope", detail },
          challenge({ error: "insufficient_scope", scope, error_description: detail }),
        );
      }
      const limited = await deps.limit(caller.userId);
      if (!limited.ok) {
        return problem(
          { code: "rate_limited", detail: `Too many requests. Try again in ${limited.retryAfterSeconds} s.` },
          { "Retry-After": String(limited.retryAfterSeconds) },
        );
      }
      const outcome = await run(caller, request, (await context?.params) ?? {});
      // Day 39: Google not answering clears up by itself; say when to try again, like /api/slots.
      if (!outcome.ok) {
        return problem(outcome, outcome.code === "calendar_unavailable" ? { "Retry-After": "30" } : {});
      }
      // Day 36: nothing to say (a DELETE): 204 No Content.
      if (outcome.data === null) return new Response(null, { status: 204, headers: NO_STORE });
      return Response.json(outcome.data, { headers: NO_STORE });
    } catch (error) {
      deps.report(error);
      return problem({ code: "internal", detail: "Something went wrong on our side. Try again." });
    }
  };
}

/** Input that fails its schema: 400 with every problem, by path ("to", "reason"). */
function invalid(error: z.ZodError): Outcome<never> {
  return {
    ok: false,
    code: "invalid_request",
    detail: "The request isn't valid.",
    errors: error.issues.map((i) => ({ path: i.path.join(".") || "(body)", message: i.message })),
  };
}

/** A small JSON body, or none at all (`{}`). Anything else is a 400, never a 500. */
async function readBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await request.text();
  if (text.length > 10_000) return { ok: false };
  if (!text.trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

const invalidInstallId: Outcome<never> = {
  ok: false,
  code: "invalid_request",
  detail: "The install id must be a UUID.",
  errors: [{ path: "installId", message: "Must be a UUID." }],
};

const READ = MCP_SCOPES.read;
const WRITE = MCP_SCOPES.write;

export function createApi(deps: EndpointDeps) {
  const id = (params: Record<string, string>) => params.id ?? "";
  return {
    me: handle(deps, READ, (caller) => getMe(deps, caller)),
    eventTypes: handle(deps, READ, (caller) => listMyEventTypes(deps, caller)),
    bookings: handle(deps, READ, async (caller, request) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      const range = bookingRangeSchema.safeParse(query);
      if (!range.success) return invalid(range.error);
      return listBookings(deps, caller, range.data);
    }),
    booking: handle(deps, READ, (caller, _request, params) => getBooking(deps, caller, id(params))),
    cancel: handle(deps, WRITE, async (caller, request, params) => {
      const body = await readBody(request);
      if (!body.ok) {
        return { ok: false, code: "invalid_request", detail: 'The body must be JSON, like {"reason": "…"}.' };
      }
      const parsed = cancelBodySchema.safeParse(body.value);
      if (!parsed.success) return invalid(parsed.error);
      return cancelBooking(deps, caller, id(params), parsed.data.reason);
    }),
    // Day 39: moving a booking. Free times are a read; the move itself a write (it emails the guest).
    freeTimes: handle(deps, READ, async (caller, request, params) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      const range = freeTimesRangeSchema.safeParse(query);
      if (!range.success) return invalid(range.error);
      return listFreeTimes(deps, caller, id(params), range.data);
    }),
    move: handle(deps, WRITE, async (caller, request, params) => {
      const body = await readBody(request);
      if (!body.ok) {
        return { ok: false, code: "invalid_request", detail: 'The body must be JSON, like {"start": "…"}.' };
      }
      const parsed = moveBodySchema.safeParse(body.value);
      if (!parsed.success) return invalid(parsed.error);
      return moveBookingTo(deps, caller, id(params), parsed.data.start);
    }),
    markNoShow: handle(deps, WRITE, (caller, _r, params) => setBookingNoShow(deps, caller, id(params), true)),
    clearNoShow: handle(deps, WRITE, (caller, _r, params) =>
      setBookingNoShow(deps, caller, id(params), false),
    ),
    // Day 36: read scope. Being told about bookings is reading them; the phone changes nothing.
    putDevice: handle(deps, READ, async (caller, request, params) => {
      const installId = installIdSchema.safeParse(params.installId);
      if (!installId.success) return invalidInstallId;
      const body = await readBody(request);
      if (!body.ok) {
        return {
          ok: false,
          code: "invalid_request",
          detail: 'The body must be JSON, like {"fid": "…"}.',
        };
      }
      const parsed = deviceBodySchema.safeParse(body.value);
      if (!parsed.success) return invalid(parsed.error);
      return putDevice(deps, caller, installId.data, parsed.data.fid);
    }),
    deleteDevice: handle(deps, READ, async (caller, _request, params) => {
      const installId = installIdSchema.safeParse(params.installId);
      if (!installId.success) return invalidInstallId;
      return deleteDevice(deps, caller, installId.data);
    }),
  };
}

export type Api = ReturnType<typeof createApi>;
