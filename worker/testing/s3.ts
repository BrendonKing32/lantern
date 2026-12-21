import { createHash } from "node:crypto";
import { expect, vi } from "vitest";

// An S3-compatible bucket in memory, standing in for the off-site provider behind `fetch`,
// for worker/offsite.ts and the scripts that read the off-site copy.

export const md5Hex = (text: string) => createHash("md5").update(text).digest("hex");
export const md5Base64 = (text: string) => createHash("md5").update(text).digest("base64");

export interface S3Request {
  method: string;
  key: string;
  query: URLSearchParams;
  headers: Headers;
  body: string;
}

/** An S3 bucket in memory, standing in for the provider behind `fetch`. */
export function fakeS3({ pageSize = 1000 } = {}) {
  const objects = new Map<string, { body: string; contentType: string | null }>();
  const requests: S3Request[] = [];
  const s3 = {
    objects,
    requests,
    /** Answer every request with this instead, to test a provider that refuses or fails. */
    answer: null as null | (() => Response | Promise<Response>),
    fetch: vi.fn(async (input: Request) => {
      const url = new URL(input.url);
      const [, bucket, ...rest] = url.pathname.split("/");
      expect(url.origin).toBe("https://s3.example.test");
      expect(bucket).toBe("lantern-offsite");
      const request: S3Request = {
        method: input.method,
        key: rest.map(decodeURIComponent).join("/"),
        query: url.searchParams,
        headers: input.headers,
        body: input.body ? await input.text() : "",
      };
      requests.push(request);
      if (s3.answer) return s3.answer();
      if (request.method === "GET" && request.query.get("list-type") === "2") {
        const prefix = request.query.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
        const start = Number(request.query.get("continuation-token") ?? 0);
        const page = keys.slice(start, start + pageSize);
        const truncated = start + pageSize < keys.length;
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>` +
            page.map((key) => `<Contents><Key>${key.replace(/&/g, "&amp;")}</Key></Contents>`).join("") +
            (truncated ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : "") +
            "</ListBucketResult>",
        );
      }
      if (request.method === "PUT") {
        if (request.headers.get("content-md5") !== md5Base64(request.body)) {
          return new Response("<Error><Code>BadDigest</Code></Error>", { status: 400 });
        }
        objects.set(request.key, { body: request.body, contentType: request.headers.get("content-type") });
        return new Response("", { status: 200 });
      }
      if (request.method === "DELETE") {
        objects.delete(request.key);
        return new Response(null, { status: 204 });
      }
      if (request.method === "GET") {
        const object = objects.get(request.key);
        return object
          ? new Response(object.body, { headers: { "content-type": object.contentType ?? "application/octet-stream" } })
          : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      }
      return new Response("<Error><Code>NotImplemented</Code></Error>", { status: 501 });
    }),
    puts: () => requests.filter((r) => r.method === "PUT").map((r) => r.key),
  };
  return s3;
}


const realDigest = crypto.subtle.digest.bind(crypto.subtle);

/** Workers' Web Crypto has MD5; Node's doesn't, so give tests the same digest. */
export function allowMd5Digest() {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
    if (algorithm === "MD5") {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array((data as ArrayBufferView).buffer, (data as ArrayBufferView).byteOffset, (data as ArrayBufferView).byteLength);
      return new Uint8Array(createHash("md5").update(bytes).digest()).buffer;
    }
    return realDigest(algorithm, data);
  });
}
