// Where uploaded bytes live. R2 on Cloudflare; a filesystem version comes with the Node build.
export interface BlobStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: ReadableStream; contentType: string; size: number } | null>;
  head(key: string): Promise<{ size: number; contentType: string } | null>;
  list(prefix: string): Promise<{ key: string; size: number }[]>;
  delete(keys: string[]): Promise<void>;
}

const meta = (o: R2Object) => ({ size: o.size, contentType: o.httpMetadata?.contentType ?? "application/octet-stream" });

export const r2Store = (bucket: R2Bucket): BlobStore => ({
  async put(key, body, contentType) { await bucket.put(key, body, { httpMetadata: { contentType } }); },
  async get(key) { const o = await bucket.get(key); return o && { ...meta(o), body: o.body }; },
  async head(key) { const o = await bucket.head(key); return o && meta(o); },
  async list(prefix) {
    const out: { key: string; size: number }[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await bucket.list({ prefix, cursor, limit: 1000 });
      for (const o of page.objects) out.push({ key: o.key, size: o.size });
      if (!page.truncated) break;
      cursor = page.cursor;
    }
    return out;
  },
  async delete(keys) {
    for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
  },
});
