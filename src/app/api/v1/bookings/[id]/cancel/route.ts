import { api } from "@/server/api";

/**
 * POST /api/v1/bookings/{id}/cancel (Day 33). POST, not DELETE: cancelling keeps the booking (it shows as
 * cancelled, and the guest is emailed); it's an action on it, with an optional reason in the body.
 */
export const POST = api.cancel;
