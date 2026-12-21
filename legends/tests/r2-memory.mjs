/**
 * r2-memory.mjs — in-memory stand-in for the Worker's R2 binding (BUCKET), for local tests only.
 * Plain JavaScript with no Node APIs, so the same file runs under Node (worker-dev.mjs) and
 * inside workerd (worker-prod-auth.cjs).
 *
 * Covers what the Worker uses: put, get (with { range }), head, delete, and multipart uploads with
 * R2's own rules, which a test should trip over just as production would:
 *   • every part but the last must have the same size, at least `minPartSize` (5 MiB in R2);
 *   • the last part may not be larger than the others;
 *   • complete() needs each listed part's etag; unknown or finished uploads throw.
 */
export function createMemoryBucket({ minPartSize = 5 * 1024 * 1024 } = {}) {
  const objects = new Map(); // key → { bytes, httpMetadata, customMetadata, etag, uploaded }
  const uploads = new Map(); // uploadId → { key, httpMetadata, customMetadata, parts: Map(n → { bytes, etag }) }
  let seq = 0;
  const bytesOf = async v => (v == null ? new Uint8Array(0) : new Uint8Array(await new Response(v).arrayBuffer()));
  const tag = () => `${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const meta = (key, o) => ({
    key, size: o.bytes.length, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: o.uploaded,
    httpMetadata: { ...o.httpMetadata }, customMetadata: { ...o.customMetadata },
  });
  const fail = (msg, code) => { throw Object.assign(new Error(`${msg} (${code})`), { code }); };

  function multipart(key, uploadId) {
    const live = () => {
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) fail('The specified multipart upload does not exist', 10024);
      return u;
    };
    return {
      key, uploadId,
      async uploadPart(partNumber, value) {
        const u = live();
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) fail('Part number must be 1 to 10000', 10011);
        const bytes = await bytesOf(value);
        const etag = tag();
        u.parts.set(partNumber, { bytes, etag });
        return { partNumber, etag };
      },
      async abort() { live(); uploads.delete(uploadId); },
      async complete(list) {
        const u = live();
        if (!Array.isArray(list) || !list.length) fail('No parts given', 10011);
        const parts = list.map(p => {
          const have = u.parts.get(p.partNumber);
          if (!have || have.etag !== p.etag) fail(`Part ${p.partNumber} was not uploaded or its etag does not match`, 10025);
          return have;
        });
        for (let i = 1; i < list.length; i++) if (list[i].partNumber <= list[i - 1].partNumber) fail('Parts must be listed in ascending order', 10025);
        const size = parts[0].bytes.length;
        parts.forEach((p, i) => {
          const last = i === parts.length - 1;
          if (!last && p.bytes.length !== size) fail('All non-trailing parts must have the same length', 10048);
          if (!last && p.bytes.length < minPartSize) fail('Your proposed upload is smaller than the minimum allowed object size', 10011);
          if (last && parts.length > 1 && p.bytes.length > size) fail('The last part may not be larger than the other parts', 10048);
        });
        const out = new Uint8Array(parts.reduce((a, p) => a + p.bytes.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p.bytes, at); at += p.bytes.length; }
        const o = { bytes: out, httpMetadata: u.httpMetadata, customMetadata: u.customMetadata, etag: `${tag()}-${parts.length}`, uploaded: new Date() };
        objects.set(key, o);
        uploads.delete(uploadId);
        return meta(key, o);
      },
    };
  }

  return {
    /** For tests: what is stored right now. */
    objects, uploads,
    async put(key, value, opts = {}) {
      const o = { bytes: await bytesOf(value), httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {}, etag: tag(), uploaded: new Date() };
      objects.set(key, o);
      return meta(key, o);
    },
    async head(key) { const o = objects.get(key); return o ? meta(key, o) : null; },
    async get(key, opts = {}) {
      const o = objects.get(key);
      if (!o) return null;
      let start = 0, end = o.bytes.length, range;
      const r = opts.range;
      if (r) {
        if (r.suffix != null) start = Math.max(0, o.bytes.length - r.suffix);
        else {
          start = r.offset || 0;
          if (start > o.bytes.length) fail('The requested range is not satisfiable', 10039);
          if (r.length != null) end = Math.min(o.bytes.length, start + r.length);
        }
        range = { offset: start, length: end - start };
      }
      const slice = o.bytes.slice(start, end);
      return { ...meta(key, o), range, body: new Response(slice).body, arrayBuffer: async () => slice.buffer };
    },
    async delete(keys) { for (const k of [].concat(keys)) objects.delete(k); },
    async createMultipartUpload(key, opts = {}) {
      const uploadId = `mpu-${tag()}${tag()}`;
      uploads.set(uploadId, { key, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {}, parts: new Map() });
      return multipart(key, uploadId);
    },
    resumeMultipartUpload(key, uploadId) { return multipart(key, uploadId); },
  };
}
