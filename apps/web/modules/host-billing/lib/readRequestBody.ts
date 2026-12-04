import type { IncomingMessage } from "node:http";

/**
 * Stripe events are small (a few kilobytes at most). Cap the payload so an
 * unauthenticated caller cannot make the webhook buffer an unbounded body.
 */
export const MAX_HOST_BILLING_WEBHOOK_BYTES = 1024 * 1024;

export class RequestBodyTooLargeError extends Error {
  constructor() {
    super("HOST_BILLING_WEBHOOK_BODY_TOO_LARGE");
  }
}

export async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const declaredLength = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_HOST_BILLING_WEBHOOK_BYTES) {
    throw new RequestBodyTooLargeError();
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    totalBytes += buffer.length;
    if (totalBytes > MAX_HOST_BILLING_WEBHOOK_BYTES) {
      throw new RequestBodyTooLargeError();
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}
