-- Day 33: the REST API (/api/v1) and the MeetReady mobile app as its one client.
--
-- 1. The API is an OAuth resource of its own: tokens for it carry `aud = urn:meetready:api`, so a token made
--    for the MCP server (`aud = …/api/mcp`) is refused here, and the reverse.
-- 2. The app is a PUBLIC native client: no secret (anyone can unpack an APK), PKCE required, a private-use
--    URI scheme for the redirect (RFC 8252), only the code and refresh grants.
-- 3. The app may ask for the API resource only. Claude and other assistants get the MCP resource only
--    (Better Auth links each new CIMD client to it), so neither can get the other's tokens.
--
-- A migration rather than a script: it runs everywhere the schema does (production and preview builds,
-- local `npm run db:migrate`, E2E and unit-test databases) with nothing to configure. Re-running it (a
-- database restored from before it) changes the client back to these values.
-- The same values live in src/lib/api.ts; mobile-client.test.ts checks they match.

INSERT INTO "oauth_resource" ("id", "identifier", "name", "created_at", "updated_at")
VALUES ('res_meetready_api', 'urn:meetready:api', 'MeetReady API', now(), now())
ON CONFLICT ("identifier") DO NOTHING;
--> statement-breakpoint
INSERT INTO "oauth_client" (
  "id", "client_id", "name", "redirect_uris", "token_endpoint_auth_method", "grant_types", "response_types",
  "require_pkce", "application_type", "scopes", "skip_consent", "disabled", "created_at", "updated_at"
)
VALUES (
  'c_meetready_mobile', 'meetready-mobile', 'MeetReady app',
  ARRAY['io.github.sakifazwad.meetready:/oauth/callback'], 'none',
  ARRAY['authorization_code', 'refresh_token'], ARRAY['code'],
  true, 'native', ARRAY['bookings:read', 'bookings:write', 'offline_access'], false, false, now(), now()
)
ON CONFLICT ("client_id") DO UPDATE SET
  "name" = excluded."name",
  "redirect_uris" = excluded."redirect_uris",
  "token_endpoint_auth_method" = excluded."token_endpoint_auth_method",
  "grant_types" = excluded."grant_types",
  "response_types" = excluded."response_types",
  "require_pkce" = excluded."require_pkce",
  "application_type" = excluded."application_type",
  "scopes" = excluded."scopes",
  "skip_consent" = excluded."skip_consent",
  "updated_at" = now();
--> statement-breakpoint
INSERT INTO "oauth_client_resource" ("id", "client_id", "resource_id", "created_at")
VALUES ('cr_meetready_mobile_api', 'meetready-mobile', 'urn:meetready:api', now())
ON CONFLICT ("client_id", "resource_id") DO NOTHING;
