// The Worker's entry (wrangler.toml main): the app's files, the /api routes (index.ts) and the household's
// Durable Object class, which Cloudflare needs exported from here.
import { handle, type Env, type HubCall } from "./index";
import { d1Store } from "./store";
import { handleLegacy, type LegacyEnv } from "./legacy";

export { Hub } from "./hub";

function hubFor(env: Env): HubCall {
  return (path, uid, init) => {
    const stub = env.HUB.get(env.HUB.idFromName(env.HOUSEHOLD));
    const headers = new Headers(init.headers);
    headers.set("X-Stocked-Uid", uid);
    return stub.fetch(`https://hub${path}`, { ...init, headers });
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // The old relay's address keeps serving the Firebase app until the move is done (legacy.ts).
    if (url.hostname.endsWith(".workers.dev"))
      return handleLegacy(request, env as unknown as LegacyEnv);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    return handle(request, { env, store: d1Store(env.DB), hub: hubFor(env) });
  },
};
