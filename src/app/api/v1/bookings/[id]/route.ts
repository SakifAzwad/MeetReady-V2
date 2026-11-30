import { api } from "@/server/api";

/** GET /api/v1/bookings/{id}: one booking in full, if the token's user hosts it (Day 33). */
export const GET = api.booking;
