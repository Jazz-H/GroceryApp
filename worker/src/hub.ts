// The household's live hub (ADR 0001): one Durable Object for Jazz and Mads's household. Every write goes
// through it, one at a time, and the moment it's saved in D1 it goes out to every open phone over a WebSocket,
// so checking off milk in the store shows on the other phone at once, like Firestore did.
//
// Sockets use the hibernation API and an automatic ping/pong reply, so an idle open app costs no Durable Object
// time on the free plan.
import { DurableObject } from "cloudflare:workers";
import { WriteError } from "../../src/shared/services/db/model";
import { d1Store, wire, Writer, type D1Like } from "./store";

export interface HubEnv {
  DB: D1Like;
  HOUSEHOLD: string;
}

export class Hub extends DurableObject<HubEnv> {
  private writer: Writer;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: HubEnv) {
    super(ctx, env);
    this.writer = new Writer(d1Store(env.DB), env.HOUSEHOLD);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  /** Runs jobs one after another, even across the awaits on D1. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  private broadcast(rev: number, rows: Parameters<typeof wire>[0][]) {
    if (!rows.length) return;
    const msg = JSON.stringify({ rev, docs: rows.map(wire) });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        // a socket that's closing
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const uid = request.headers.get("X-Stocked-Uid") ?? "";
    if (!uid) return Response.json({ error: "No member" }, { status: 401 });

    if (url.pathname === "/live") {
      if (request.headers.get("Upgrade") !== "websocket")
        return new Response("Expected a WebSocket", { status: 426 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [uid]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (request.method !== "POST")
      return new Response("Not found", { status: 404 });
    const body = await request.json().catch(() => null);
    try {
      if (url.pathname === "/write") {
        const out = await this.serial(() =>
          this.writer.apply(body, uid, Date.now()),
        );
        this.broadcast(out.rev, out.rows);
        return Response.json({ rev: out.rev, docs: out.rows.map(wire) });
      }
      if (url.pathname === "/load") {
        const docs = (body as { docs?: unknown })?.docs;
        if (!Array.isArray(docs))
          throw new WriteError("invalid-argument", "Send { docs: [...] }");
        const out = await this.serial(() =>
          this.writer.load(docs, uid, Date.now()),
        );
        // Phones pick it all up with a full sync; tell them to.
        for (const ws of this.ctx.getWebSockets()) ws.close(4000, "reload");
        return Response.json(out);
      }
    } catch (e) {
      if (e instanceof WriteError) {
        const status = {
          "not-found": 404,
          "invalid-argument": 400,
          "permission-denied": 403,
          aborted: 409,
        }[e.code];
        return Response.json({ error: e.message, code: e.code }, { status });
      }
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === "ping") ws.send("pong");
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1006 ? 1000 : code, "bye");
    } catch {
      // already closed
    }
  }
}
