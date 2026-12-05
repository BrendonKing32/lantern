import type { Env } from "./env";

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: object) {
    super(message);
  }
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;

async function parseBoundedBody<T>(
  req: Request,
  maxBytes: number,
  parse: (response: Response) => Promise<T>,
  invalidMessage: string,
): Promise<T> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("maxBytes must be a non-negative safe integer");
  }

  const contentLength = req.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) throw new HttpError(400, "Invalid Content-Length");
    if (Number(contentLength) > maxBytes) {
      throw new HttpError(413, "Request body is too large. Reduce its size and try again.");
    }
  }

  let exceededLimit = false;
  const source = req.body;
  const limitedStream = source
    ? (() => {
      const reader = source.getReader();
      let received = 0;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              reader.releaseLock();
              controller.close();
              return;
            }
            received += value.byteLength;
            if (received > maxBytes) {
              exceededLimit = true;
              const error = new HttpError(413, "Request body is too large. Reduce its size and try again.");
              controller.error(error);
              void reader.cancel(error).catch((cancelError) => {
                console.error("could not cancel oversized request body", cancelError);
              });
              return;
            }
            controller.enqueue(value);
          } catch (error) {
            controller.error(error);
          }
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
    })()
    : null;
  const headers = new Headers();
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);

  try {
    return await parse(new Response(limitedStream, { headers }));
  } catch {
    if (exceededLimit) {
      throw new HttpError(413, "Request body is too large. Reduce its size and try again.");
    }
    throw new HttpError(400, invalidMessage);
  }
}

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
export const chapterKey = (projectId: string, chapterId: string) =>
  `projects/${projectId}/chapters/${chapterId}.md`;
export const snapshotKey = (projectId: string, chapterId: string, snapshotId: string) =>
  `projects/${projectId}/chapters/${chapterId}/history/${snapshotId}.md`;
export const MARKDOWN = { httpMetadata: { contentType: "text/markdown; charset=utf-8" } };

export function body<T>(req: Request, maxBytes = DEFAULT_BODY_LIMIT_BYTES): Promise<T> {
  return parseBoundedBody(req, maxBytes, (response) => response.json() as Promise<T>, "Invalid JSON body");
}

export async function formData(req: Request, maxBytes: number): Promise<FormData> {
  return parseBoundedBody(req, maxBytes, (response) => response.formData(), "Send attachment fields as multipart form data");
}

export function cleanTitle(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const t = value.trim().slice(0, 200);
  return t || fallback;
}

export type Params = Record<string, string>;
export type Handler = (req: Request, env: Env, p: Params, email?: string) => Promise<Response>;

export function isDay(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}
