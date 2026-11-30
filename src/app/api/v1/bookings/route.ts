import { api } from "@/server/api";

/** GET /api/v1/bookings?from=…&to=…: bookings overlapping a range of at most 42 days (Day 33). */
export const GET = api.bookings;
