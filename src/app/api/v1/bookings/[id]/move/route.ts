import { api } from "@/server/api";

/**
 * POST /api/v1/bookings/{id}/move (Day 39), body {"start": "…"}. POST, like cancel: an action with side
 * effects (the guest is emailed the new time), not an edit of a field. Repeating it is safe.
 */
export const POST = api.move;
