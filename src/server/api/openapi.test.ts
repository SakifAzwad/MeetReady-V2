import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { openApiDocument } from "./openapi";

/*
 * Day 33: the published contract and the code can't drift apart.
 *  - Every route file under src/app/api/v1 is in the document, with exactly
 *    the methods it exports (a new endpoint without docs fails here).
 *  - Every $ref points at something that exists.
 *  - Responses may gain fields later (not a breaking change), so no response
 *    schema forbids extra properties.
 * The schemas themselves come from the Zod schemas the endpoint tests parse
 * every response with (endpoint.test.ts).
 */

const ROOT = join(process.cwd(), "src/app/api/v1");
const doc = openApiDocument("https://meetready.test");

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? routeFiles(join(dir, e.name)) : e.name === "route.ts" ? [join(dir, e.name)] : [],
  );
}

/** "bookings/[id]/cancel/route.ts" → "/bookings/{id}/cancel", with the HTTP methods it exports. */
const routes = routeFiles(ROOT)
  .map((file) => ({
    // Day 36 story 6: on Windows `relative` uses "\\": URL paths always use "/".
    path: `/${relative(ROOT, file)
      .split(sep)
      .join("/")
      .replace(/\/?route\.ts$/, "")}`.replace(/\[(\w+)\]/g, "{$1}"),
    methods: [
      ...readFileSync(file, "utf8").matchAll(
        /export (?:const|function|async function) (GET|POST|PUT|PATCH|DELETE)\b/g,
      ),
    ]
      .map((m) => m[1]!.toLowerCase())
      .sort(),
  }))
  .filter((r) => r.path !== "/openapi.json"); // the document itself

describe("the OpenAPI document (Day 33)", () => {
  it("describes every route with exactly the methods it has", () => {
    expect(routes.length).toBeGreaterThanOrEqual(6);
    const documented = Object.fromEntries(
      Object.entries(doc.paths).map(([path, ops]) => [path, Object.keys(ops).sort()]),
    );
    expect(documented).toEqual(Object.fromEntries(routes.map((r) => [r.path, r.methods])));
  });

  it("resolves every $ref", () => {
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/(\w+)\/(\w+)"/g)];
    expect(refs.length).toBeGreaterThan(10);
    for (const [, kind, name] of refs) {
      const section = doc.components[kind as keyof typeof doc.components] as Record<string, unknown>;
      expect(section?.[name!], `${kind}/${name}`).toBeDefined();
    }
  });

  it("lets responses gain fields, and describes the cancel body as a client sends it", () => {
    const schemas = doc.components.schemas;
    expect(JSON.stringify(schemas.Booking)).not.toContain('"additionalProperties":false');
    expect(schemas.Booking).toMatchObject({
      required: expect.arrayContaining(["actions", "brief", "notes"]),
    });
    expect(schemas.CancelRequest).toMatchObject({
      properties: { reason: { anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }] } },
    });
  });

  it("names the OAuth endpoints and the API's server for this deployment", () => {
    expect(doc.servers).toEqual([{ url: "https://meetready.test/api/v1" }]);
    expect(doc.components.securitySchemes.oauth.flows.authorizationCode.tokenUrl).toBe(
      "https://meetready.test/api/auth/oauth2/token",
    );
  });
});
