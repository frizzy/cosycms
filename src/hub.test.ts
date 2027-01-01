import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "./hub.ts";

test("hub: accepts hibernatable WebSockets, configures ping auto-response, and coalesces bursts", async () => {
  const realPair = (globalThis as any).WebSocketPair;
  const realAuto = (globalThis as any).WebSocketRequestResponsePair;
  const realResponse = globalThis.Response;

  const sockets = new Set<any>();
  let autoPair: [string, string] | undefined;
  const state = {
    acceptWebSocket: (ws: any) => sockets.add(ws),
    getWebSockets: () => [...sockets],
    setWebSocketAutoResponse: (pair: any) => { autoPair = [pair.request, pair.response]; },
  };

  class FakeSocket {
    sent: string[] = [];
    closed = false;
    send(m: string) { if (this.closed) throw new Error("closed"); this.sent.push(m); }
    close() { this.closed = true; sockets.delete(this); }
  }
  (globalThis as any).WebSocketPair = class {
    0 = new FakeSocket();
    1 = new FakeSocket();
  };
  (globalThis as any).WebSocketRequestResponsePair = class {
    request: string;
    response: string;
    constructor(request: string, response: string) { this.request = request; this.response = response; }
  };
  // Node's Response rejects status 101; workerd allows it with `webSocket`.
  (globalThis as any).Response = class {
    status: number;
    webSocket?: any;
    constructor(_body: unknown, init?: any) { this.status = init?.status ?? 200; this.webSocket = init?.webSocket; }
  };

  try {
    const hub = new Hub(state as any);
    assert.deepEqual(autoPair, ["ping", "pong"]);

    const nonWs = await hub.fetch(new Request("https://hub/stream"));
    assert.equal(nonWs.status, 426);

    const req = () => new Request("https://hub/stream", { headers: { upgrade: "websocket" } });
    const a = await hub.fetch(req());
    const b = await hub.fetch(req());
    assert.equal(a.status, 101);
    assert.equal(b.status, 101);
    assert.equal(sockets.size, 2);

    const [sa, sb] = [...sockets];
    for (let i = 0; i < 3; i++) assert.equal((await hub.fetch(new Request("https://hub/ping", { method: "POST" }))).status, 204);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(sa.sent, ["changed"]);
    assert.deepEqual(sb.sent, ["changed"]);

    hub.webSocketClose(sb, 1000, "bye");
    assert.equal(sockets.size, 1);

    await hub.fetch(new Request("https://hub/ping", { method: "POST" }));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(sa.sent, ["changed", "changed"]);
  } finally {
    (globalThis as any).WebSocketPair = realPair;
    (globalThis as any).WebSocketRequestResponsePair = realAuto;
    globalThis.Response = realResponse;
  }
});
