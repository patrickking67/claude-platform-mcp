/**
 * Who is signing in, according to Cloudflare Access.
 *
 * Access sits in front of /authorize and signs an assertion for everyone it lets
 * through. The assertion is verified here too: a Worker that trusts Access to be
 * in front is one routing mistake away from being open.
 */

import { env } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const { ACCESS_TEAM_DOMAIN: team = "", ACCESS_AUD: audience = "" } = env as unknown as Partial<Record<string, string>>;

/** Access's public keys, cached by jose. Not tied to any request or person. */
let keys: JWTVerifyGetKey | undefined;

/** The verified email address in lower case, or null when there is no valid sign-in for this application. */
export async function signedInUser(request: Request): Promise<string | null> {
  const assertion = request.headers.get("cf-access-jwt-assertion");
  if (!assertion || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !audience) return null;
  const issuer = `https://${team}`;
  keys ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { timeoutDuration: 5_000 });
  try {
    const { payload } = await jwtVerify(assertion, keys, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    // Service tokens carry no email. Every connection belongs to a person the log can name.
    return typeof payload.email === "string" && payload.email ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}
