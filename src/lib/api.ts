/*
 * The REST API (Day 33): its path, its OAuth resource, and the mobile app that
 * calls it. A plain module: the auth config, the API routes, the consent page
 * and the dashboard read the same names. The app's client row is created by
 * migration 0017 with these same values (mobile-client.test.ts checks).
 */

/** Every endpoint lives under this path. A breaking change gets /api/v2; v1 keeps working meanwhile. */
export const API_PATH = "/api/v1";

/**
 * The API's OAuth resource identifier (RFC 8707), and so the `aud` of its access tokens.
 *
 * A URN rather than the API's URL: the identifier names the API, not where it runs, so the client's link to
 * it can be a plain migration that's the same in every environment (production, previews, local, tests).
 * Deployments still can't accept each other's tokens: the issuer (the deployment's own URL) is checked too.
 */
export const API_RESOURCE = "urn:meetready:api";

/** The MeetReady mobile app (Flutter, Day 34 on): a public client, PKCE, no secret. */
export const MOBILE_CLIENT = {
  id: "meetready-mobile",
  name: "MeetReady app",
  /**
   * A private-use URI scheme, reverse-DNS of a domain Sakif controls (sakifazwad.github.io), as RFC 8252
   * asks, so it can't clash with another app's. Also the Android applicationId. Never changes once released.
   */
  redirectUri: "io.github.sakifazwad.meetready:/oauth/callback",
} as const;

/** Bookings asked for in one request cover at most this many days (the app asks for a day or a week). */
export const MAX_RANGE_DAYS = 42;

/**
 * Day 39: free times for a move, per request (the app asks a week at a time). Each request works out every
 * host's availability and reads their Google Calendars: 14 days is MCP's find_free_times cap too.
 */
export const MAX_FREE_TIMES_DAYS = 14;
