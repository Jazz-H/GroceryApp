// Checking Cloudflare Access's sign-in on a request to Stocked's API. Copied from Homebase J+M
// (Jazz-H/HomeStretchApp apps/homebase/server/access.ts, itself from Jarvis), Dec 18, 2026: Access already stops anyone
// who isn't signed in at the edge; the API checks the token it adds anyway (Cf-Access-Jwt-Assertion).
// RS256 with the team's public keys, the app's audience tag, the team as issuer, and not expired.
// Web Crypto only: runs on the Worker and in Node's tests.

export interface AccessConfig {
  team: string; // https://<team>.cloudflareaccess.com
  aud: string; // the Access application's audience tag
}
type Jwk = JsonWebKey & { kid?: string };

const keyCache = new Map<string, { at: number; keys: Jwk[] }>();
const KEYS_FOR_MS = 60 * 60 * 1000;

const b64uBytes = (s: string) => {
  const b = atob(
    s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4),
  );
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64uJson = (s: string) =>
  JSON.parse(new TextDecoder().decode(b64uBytes(s)));

async function teamKeys(
  team: string,
  fetchImpl: typeof fetch,
  now: number,
  fresh = false,
): Promise<Jwk[]> {
  const hit = keyCache.get(team);
  if (hit && !fresh && now - hit.at < KEYS_FOR_MS) return hit.keys;
  const res = await fetchImpl(`${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access keys: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = (body.keys ?? []).filter((k) => k.kty === "RSA");
  keyCache.set(team, { at: now, keys });
  return keys;
}

// The signed-in email when the token is good; null otherwise (never throws for a bad token)
export async function verifyAccess(
  token: string | null,
  cfg: AccessConfig,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<string | null> {
  return (await verifyAccessClaims(token, cfg, fetchImpl, now))?.email ?? null;
}

// Who the good token is: a person's email, or, for an Access service token, its common name (the token's
// client id; the email is then ""). null when the token isn't good. The Pi's store (Nov 20) trusts the
// caller header only from the Worker's service token, by this common name.
export interface AccessClaims {
  email: string;
  commonName: string;
}
export async function verifyAccessClaims(
  token: string | null,
  cfg: AccessConfig,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<AccessClaims | null> {
  if (!token || !cfg.team || !cfg.aud) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let head: { alg?: string; kid?: string },
    body: {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      nbf?: number;
      email?: string;
      common_name?: string;
    };
  try {
    head = b64uJson(parts[0]);
    body = b64uJson(parts[1]);
  } catch {
    return null;
  }
  if (head.alg !== "RS256") return null;
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!aud.includes(cfg.aud)) return null;
  if (body.iss !== cfg.team) return null;
  if (typeof body.exp !== "number" || body.exp * 1000 <= now) return null;
  if (typeof body.nbf === "number" && body.nbf * 1000 > now + 60_000)
    return null;
  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sig = b64uBytes(parts[2]);
  for (const fresh of [false, true]) {
    let keys: Jwk[];
    try {
      keys = await teamKeys(cfg.team, fetchImpl, now, fresh);
    } catch {
      return null;
    }
    const match = keys.filter((k) => !head.kid || k.kid === head.kid);
    for (const jwk of match) {
      try {
        const key = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, data))
          return {
            email: typeof body.email === "string" ? body.email : "",
            commonName:
              typeof body.common_name === "string" ? body.common_name : "",
          };
      } catch {
        // a key that doesn't import or verify: try the next
      }
    }
    if (match.length) return null; // the key was there and the signature is wrong
    // an unknown key id: the keys may have rotated; fetch them once more
  }
  return null;
}

export function clearAccessKeys() {
  keyCache.clear();
}
