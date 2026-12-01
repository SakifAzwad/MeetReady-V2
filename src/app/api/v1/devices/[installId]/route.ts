import { api } from "@/server/api";

/**
 * /api/v1/devices/{installId} (Day 36): PUT registers this install of the app for push notifications (or
 * updates its FCM token after a rotation), DELETE removes it at sign-out. Both idempotent. The install id is
 * a UUID the app makes once; the FCM token goes in the body, never in the URL.
 */
export const PUT = api.putDevice;
export const DELETE = api.deleteDevice;
