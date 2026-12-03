import "server-only";
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { db } from "@/db";
import { env } from "@/lib/env";
import { scrubError } from "@/lib/monitoring";
import { auth } from "@/server/auth";
import { calendarBusy } from "@/server/calendar";
import { jobs } from "@/server/jobs";
import { hasConsent } from "@/server/mcp/clients";
import { rateLimit } from "@/server/rate-limit";
import { createApi } from "./endpoint";
import { createVerifier } from "./verify";

/*
 * The REST API's real wiring (Day 33): the database, Better Auth's keys, the
 * consent check the MCP route uses, the per-host limit, the same background
 * job as the dashboard's Cancel and Move, Google Calendar, and Sentry. Tests build the same API with
 * their own deps (endpoint.test.ts).
 */
export const api = createApi({
  db,
  appUrl: new URL(env.BETTER_AUTH_URL).origin,
  now: () => new Date(),
  verify: createVerifier(auth),
  hasConsent: (userId, clientId) => hasConsent(db, userId, clientId),
  limit: (userId) => rateLimit([["api_host", userId]]),
  // Day 39: Google Calendar for free times (cached) and moves (live), the same reader as the booking page.
  calendar: calendarBusy,
  // Google first, then the guest's email: after the response, as a background job (Day 17).
  onChanged: (change) => after(() => jobs.bookingChanged(change)),
  // Errors can carry query values (Drizzle's `params:`): scrubbed, like everywhere else.
  report: (error) => Sentry.captureException(scrubError(error), { tags: { area: "api" } }),
});
