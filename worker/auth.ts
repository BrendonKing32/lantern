import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { Env } from "./env";
import { HttpError } from "./http";

const jwksByIssuer = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Who a private request comes from, once Access has signed it. A service token (the backup
 * restore script) has no email; Access names it by its Client ID in common_name instead.
 */
export interface AccessIdentity {
  email: string;
  serviceToken: boolean;
}

export async function authorize(req: Request, env: Env): Promise<string> {
  return (await accessIdentity(req, env)).email;
}

export async function accessIdentity(req: Request, env: Env): Promise<AccessIdentity> {
  if (env.DEV_BYPASS === "true") return { email: "dev@localhost", serviceToken: false };
  // Fail closed: if Access isn't configured yet, no private API request gets in.
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    throw new HttpError(503, "Access is not configured for this deployment");
  }
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new HttpError(401, "Not signed in");
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  let payload: JWTPayload;
  try {
    let jwks = jwksByIssuer.get(issuer);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
      jwksByIssuer.set(issuer, jwks);
    }
    const verified = await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD });
    payload = verified.payload;
  } catch {
    throw new HttpError(401, "Invalid Access token");
  }
  if (typeof payload.email === "string") return { email: payload.email.trim().toLowerCase(), serviceToken: false };
  return { email: "unknown", serviceToken: typeof payload.common_name === "string" && payload.common_name !== "" };
}
