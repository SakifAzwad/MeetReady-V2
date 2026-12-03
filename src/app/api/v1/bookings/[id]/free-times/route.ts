import { api } from "@/server/api";

/**
 * GET /api/v1/bookings/{id}/free-times?from=…&to=… (Day 39): where the booking can move to, a week at a time
 * for the app's Move screen. Read scope: it changes nothing.
 */
export const GET = api.freeTimes;
