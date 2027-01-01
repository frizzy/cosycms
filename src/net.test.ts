import test from "node:test";
import assert from "node:assert/strict";
import { assertPublicUrl, readBodyCapped } from "./net.ts";
import { clientOf } from "./ratelimit.ts";

test("assertPublicUrl allows public https URLs and blocks private/metadata/loopback hosts", () => {
  assert.equal(assertPublicUrl("https://example.com/hook").hostname, "example.com");
  assert.throws(() => assertPublicUrl("http://example.com/hook"));
  assert.equal(assertPublicUrl("http://example.com/hook", { allowHttp: true }).hostname, "example.com");

  const blocked = [
    "https://localhost/x",
    "https://foo.localhost/x",
    "https://service.local/x",
    "https://db.internal/x",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://127.0.0.1/x",
    "https://127.0.0.2/x",
    "https://10.0.8.25/x",
    "https://172.16.0.1/x",
    "https://192.168.1.1/x",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/x",
    "https://0.0.0.0/x",
    "https://2130706433/x",
    "https://0x7f000001/x",
    "https://[::1]/x",
    "https://[fe80::1]/x",
    "https://[fd00:ec2::254]/x",
    "https://[::ffff:127.0.0.1]/x",
    "https://[::ffff:7f00:1]/x",
    "https://[::ffff:169.254.169.254]/x",
  ];
  for (const url of blocked) {
    assert.throws(() => assertPublicUrl(url), `expected blocked: ${url}`);
  }
});

test("readBodyCapped reads small bodies and rejects oversized streams", async () => {
  const ok = await readBodyCapped(new Response("hello", { headers: { "content-length": "5" } }), 10);
  assert.equal(new TextDecoder().decode(ok), "hello");

  await assert.rejects(() => readBodyCapped(new Response("x".repeat(20), { headers: { "content-length": "20" } }), 10));

  const stream = new ReadableStream<Uint8Array>({
    start(ctl) {
      ctl.enqueue(new Uint8Array(6));
      ctl.enqueue(new Uint8Array(6));
      ctl.close();
    },
  });
  await assert.rejects(() => readBodyCapped(new Response(stream), 10));
});

test("clientOf prefers cf-connecting-ip when trusted and rightmost x-forwarded-for", () => {
  assert.equal(clientOf(new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9, 5.6.7.8" })), "1.2.3.4");
  assert.equal(clientOf(new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9, 5.6.7.8" }), false), "5.6.7.8");
  assert.equal(clientOf(new Headers({ "x-forwarded-for": "spoofed, 203.0.113.10" })), "203.0.113.10");
  assert.equal(clientOf(new Headers()), "unknown");
});
