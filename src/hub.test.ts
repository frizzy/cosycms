import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "./hub.ts";

test("hub: every open stream gets one 'changed' for a burst of pings, and a closed stream is dropped", async () => {
  const hub = new Hub(), dec = new TextDecoder();
  const a = (await hub.fetch(new Request("https://hub/stream"))), b = (await hub.fetch(new Request("https://hub/stream")));
  assert.equal(a.headers.get("content-type"), "text/event-stream");
  const ra = a.body!.getReader(), rb = b.body!.getReader();
  assert.match(dec.decode((await ra.read()).value), /connected/);
  await rb.read();
  for (let i = 0; i < 3; i++) assert.equal((await hub.fetch(new Request("https://hub/ping", { method: "POST" }))).status, 204);
  assert.equal(dec.decode((await ra.read()).value), "event: changed\ndata: 1\n\n");
  assert.equal(dec.decode((await rb.read()).value), "event: changed\ndata: 1\n\n");
  await rb.cancel(); // the tab closes
  await hub.fetch(new Request("https://hub/ping", { method: "POST" }));
  assert.equal(dec.decode((await ra.read()).value), "event: changed\ndata: 1\n\n", "the other tab still gets it; the burst was one message");
  await ra.cancel();
  await new Promise((r) => setTimeout(r, 200)); // let the stopped timers settle
  assert.equal((hub as any).streams.size, 0);
  (hub as any).beat && clearInterval((hub as any).beat); // the keep-alive stops by itself on the next send; don't hold the test open
});
