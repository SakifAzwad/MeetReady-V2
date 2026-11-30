import { api } from "@/server/api";

/**
 * /api/v1/bookings/{id}/no-show (Day 33): PUT marks it, DELETE removes the mark. The no-show is a small
 * resource of its own that exists or doesn't, so both verbs are idempotent by HTTP's own definition: a
 * retried request can't do anything the first one didn't.
 */
export const PUT = api.markNoShow;
export const DELETE = api.clearNoShow;
