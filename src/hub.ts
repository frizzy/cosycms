// Live push for the admin using Cloudflare Durable Object WebSocket Hibernation.
// One Durable Object holds the open WebSockets (one per browser tab) and, when told that something changed,
// sends each of them a bare "changed". It carries no data: the admin then asks /pulse as it always did,
// so what a person may see is still decided there.
// Because connections use ctx.acceptWebSocket() with auto-response pings and no setInterval, the DO can
// hibernate with zero duration billing while tabs sit idle.
// Polling stays as the fallback (and the only way when there is no HUB binding, e.g. in tests).

type HubState = Pick<DurableObjectState, "acceptWebSocket" | "getWebSockets" | "setWebSocketAutoResponse">;

export class Hub {
  private ctx: HubState;
  private pending?: ReturnType<typeof setTimeout>;

  constructor(ctx: HubState, _env?: unknown) {
    this.ctx = ctx;
    if (typeof WebSocketRequestResponsePair === "function") {
      ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  private broadcast(text: string) {
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(text); } catch { try { ws.close(1011, "send failed"); } catch { /* already gone */ } }
    }
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method === "POST") {
      // Several changes in quick succession are one message.
      this.pending ??= setTimeout(() => { this.pending = undefined; this.broadcast("changed"); }, 150);
      return new Response(null, { status: 204 });
    }
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  webSocketClose(ws: WebSocket, code: number, reason: string) {
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  webSocketError(ws: WebSocket) {
    try { ws.close(1011, "socket error"); } catch { /* already closed */ }
  }
}

type HubEnv = { HUB?: DurableObjectNamespace };
const stub = (env: HubEnv) => env.HUB?.get(env.HUB.idFromName("admin"));
/** Tell every open admin to look again. Never throws; nothing happens without the binding. */
export const ping = (env: HubEnv) => stub(env)?.fetch("https://hub/ping", { method: "POST" }).then(() => {}, () => {});
/** Upgrade a tab's connection to the live WebSocket, or undefined when there is no hub (the admin then keeps polling). */
export const stream = (env: HubEnv, req: Request) => stub(env)?.fetch("https://hub/stream", { headers: req.headers });
