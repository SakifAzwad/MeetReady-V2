import { getLocalJwksSource } from "@better-auth/oauth-provider/internal";
import { createDpopReplayStore, requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import { API_RESOURCE } from "@/lib/api";
import type { Auth } from "@/server/auth/config";
import type { ApiCaller } from "./types";

/*
 * Checks the access token on an API request (Day 33): signature (our JWT keys,
 * read in-process like the MCP route does), issuer (this deployment), audience
 * (the API, never the MCP server), expiry, and that it names a user (`sub`) and
 * a client (`azp`).
 *
 * Not `requireMcpAuth`: that one answers in JSON-RPC (MCP's format) and only
 * accepts an https URL as the resource. The API answers in problem+json with an
 * RFC 6750 challenge, and its resource is a URN (src/lib/api.ts). Same checks,
 * from the same Better Auth functions.
 */

export type Verified =
  | { ok: true; caller: ApiCaller }
  | {
      ok: false;
      /** RFC 6750: `invalid_token` when a token was sent and failed; nothing when none was sent. */
      error: "missing_token" | "invalid_token";
      detail: string;
    };

export type Verifier = (request: Request) => Promise<Verified>;

export function createVerifier(auth: Auth): Verifier {
  return async (request) => {
    const context = await auth.$context;
    if (!request.headers.get("authorization")) {
      return {
        ok: false,
        error: "missing_token",
        detail: "Sign in: send an access token as `Authorization: Bearer …`.",
      };
    }
    let claims: JWTPayload;
    try {
      claims = await verifyAccessTokenRequest(requestToResourceInput(request), {
        verifyOptions: { issuer: context.baseURL, audience: API_RESOURCE, requiredClaims: ["sub", "azp"] },
        // Our typed auth context is narrower than the generic one the helper takes (same object).
        ...(getLocalJwksSource(context as unknown as Parameters<typeof getLocalJwksSource>[0], request) ??
          {}),
        jwksUrl: `${context.baseURL}/jwks`,
        dpop: { replayStore: createDpopReplayStore(context) },
      });
    } catch (error) {
      // Better Auth reports a bad token as a 401 APIError; anything else (keys unreadable) is ours: a 500.
      if (isUnauthorized(error)) {
        return { ok: false, error: "invalid_token", detail: "The access token is invalid or has expired." };
      }
      throw error;
    }
    const caller = callerFromClaims(claims);
    if (!caller) return { ok: false, error: "invalid_token", detail: "The access token names no user." };
    return { ok: true, caller };
  };
}

function isUnauthorized(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error.status === "UNAUTHORIZED" || error.status === 401)
  );
}

export function callerFromClaims(claims: JWTPayload): ApiCaller | null {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const clientId = typeof claims.azp === "string" ? claims.azp : "";
  if (!userId || !clientId) return null;
  const scope = typeof claims.scope === "string" ? claims.scope : "";
  return { userId, clientId, scopes: new Set(scope.split(" ").filter(Boolean)) };
}
