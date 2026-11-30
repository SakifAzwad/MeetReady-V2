import { env } from "@/lib/env";
import { openApiDocument } from "@/server/api/openapi";

/**
 * GET /api/v1/openapi.json: the API's contract (Day 33), public like any API reference. Built from the
 * same Zod schemas the routes use, so it can't describe an API that isn't there.
 */
export function GET() {
  return Response.json(openApiDocument(new URL(env.BETTER_AUTH_URL).origin), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
