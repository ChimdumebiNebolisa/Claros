export const STORAGE_HOST = "claros-storage.internal";
const OBJECT_MAX = 64 * 1024 * 1024;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const GENERATION = /^[1-9][0-9]{0,38}$/u;

export function objectKey(request) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  if (
    url.host !== STORAGE_HOST || url.pathname !== "/object" ||
    url.searchParams.getAll("key").length !== 1 || (!key?.startsWith("assignments/") && key !== "billing/speech.json") ||
    key.length > 512 || !key.split("/").every((segment) => SEGMENT.test(segment))
  ) return null;
  return key;
}

function headersFor(object) {
  const generation = object.customMetadata?.generation;
  const digest = object.customMetadata?.sha256;
  const contentType = object.httpMetadata?.contentType;
  if (!GENERATION.test(generation) || !DIGEST.test(digest) || !contentType) {
    throw new Error("Invalid object metadata");
  }
  return new Headers({
    "Cache-Control": "private, no-store",
    "X-Claros-Generation": generation,
    "X-Claros-SHA256": digest,
    "X-Claros-Content-Type": contentType,
    "X-Claros-Object-Size": String(object.size),
  });
}

export async function readObject(bucket, key, request) {
  const range = request.headers.get("Range");
  if (range === null) {
    const object = await bucket.get(key);
    if (!object) return new Response(null, { status: 404 });
    return new Response(object.body, { headers: headersFor(object) });
  }
  const [, first, last] = /^bytes=([0-9]{1,8})-([0-9]{1,8})$/u.exec(range) ?? [];
  const start = Number(first);
  const end = Number(last);
  if (!first || !last || end < start || end >= OBJECT_MAX) return new Response(null, { status: 416 });
  const object = await bucket.get(key, { range: { offset: start, length: end - start + 1 } });
  if (!object) return new Response(null, { status: 404 });
  if (end >= object.size) {
    await object.body.cancel();
    return new Response(null, { status: 416 });
  }
  const headers = headersFor(object);
  headers.set("Content-Range", `bytes ${start}-${end}/${object.size}`);
  return new Response(object.body, { status: 206, headers });
}

export async function mutateObject(bucket, key, request) {
  const generation = request.headers.get("X-Claros-Generation");
  const create = request.method === "PUT" && request.headers.get("If-None-Match") === "*" && !generation;
  if (!create && !GENERATION.test(generation)) return new Response(null, { status: 400 });

  // The per-key Durable Object serializes this precondition and the R2 write
  // or delete. R2's ETag can repeat for identical bytes and cannot identify a generation.
  const current = await bucket.head(key);
  if (!create && !current) return new Response(null, { status: 404 });
  if (create ? current !== null : current.customMetadata?.generation !== generation) {
    return new Response(null, { status: 412 });
  }
  if (request.method === "DELETE") {
    await bucket.delete(key);
    return new Response(null, { status: 204 });
  }

  const length = request.headers.get("Content-Length");
  const size = Number(length);
  const sha256 = request.headers.get("X-Claros-SHA256");
  const contentType = request.headers.get("Content-Type");
  if (!length || !/^[0-9]{1,8}$/u.test(length) || size > OBJECT_MAX ||
      !DIGEST.test(sha256) || !/^[\x20-\x7e]{1,128}$/u.test(contentType) || !contentType ||
      (size > 0 && !request.body)) {
    return new Response(null, { status: 400 });
  }
  const customMetadata = {
    sha256,
    generation: BigInt(`0x${crypto.randomUUID().replaceAll("-", "")}`).toString(),
  };
  const options = { sha256, customMetadata, httpMetadata: { contentType } };
  if (size === 0) {
    if ((await request.arrayBuffer()).byteLength !== 0) return new Response(null, { status: 400 });
    const object = await bucket.put(key, new Uint8Array(), options);
    return new Response(null, { status: 201, headers: headersFor(object) });
  }
  // R2 requires a known-length stream. Keep large PDF objects out of Worker memory.
  const body = new FixedLengthStream(size);
  const piping = request.body.pipeTo(body.writable);
  const [object] = await Promise.all([bucket.put(key, body.readable, options), piping]);
  return new Response(null, { status: 201, headers: headersFor(object) });
}
