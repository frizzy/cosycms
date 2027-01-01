// Live push for the admin. One Durable Object holds the open event streams (one per browser tab) and, when told that something changed, sends each of
// them a bare "changed". It carries no data: the admin then asks /pulse as it always did, so what a person may see is still decided there.
// Polling stays as the fallback (and the only way when there is no HUB binding, e.g. in tests).
const enc = new TextEncoder();
export class Hub {
  private streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private pending?: ReturnType<typeof setTimeout>;
  private beat?: ReturnType<typeof setInterval>;
  // state and env are what a Durable Object is constructed with; not needed here.
  constructor(_state?: unknown, _env?: unknown) {}

  private send(text: string) {
    const bytes = enc.encode(text);
    for (const s of this.streams) try { s.enqueue(bytes); } catch { this.streams.delete(s); } // a tab that went away
    if (!this.streams.size && this.beat) { clearInterval(this.beat); this.beat = undefined; }
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method === "POST") {
      // Several changes in quick succession are one message.
      this.pending ??= setTimeout(() => { this.pending = undefined; this.send("event: changed\ndata: 1\n\n"); }, 150);
      return new Response(null, { status: 204 });
    }
    let me: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => { me = c; this.streams.add(c); c.enqueue(enc.encode("retry: 3000\n: connected\n\n")); this.beat ??= setInterval(() => this.send(": keep-alive\n\n"), 25_000); },
      cancel: () => { this.streams.delete(me); if (!this.streams.size && this.beat) { clearInterval(this.beat); this.beat = undefined; } },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }
}

type HubEnv = { HUB?: DurableObjectNamespace };
const stub = (env: HubEnv) => env.HUB?.get(env.HUB.idFromName("admin"));
/** Tell every open admin to look again. Never throws; nothing happens without the binding. */
export const ping = (env: HubEnv) => stub(env)?.fetch("https://hub/ping", { method: "POST" }).then(() => {}, () => {});
/** An event stream for one tab, or undefined when there is no hub (the admin then keeps polling). */
export const stream = (env: HubEnv, signal: AbortSignal) => stub(env)?.fetch("https://hub/stream", { signal });
