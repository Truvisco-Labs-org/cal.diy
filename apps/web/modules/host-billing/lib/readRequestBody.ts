import type { IncomingMessage } from "node:http";

/**
 * Stripe events are small (a few kilobytes at most). Cap the payload so an
 * unauthenticated caller cannot make the webhook buffer an unbounded body.
 */
export const MAX_HOST_BILLING_WEBHOOK_BYTES = 1024 * 1024;

export class RequestBodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super("HOST_BILLING_WEBHOOK_BODY_TOO_LARGE");
  }
}

export async function readRequestBody(
  request: IncomingMessage,
  maxBytes: number = MAX_HOST_BILLING_WEBHOOK_BYTES
): Promise<Buffer> {
  const declaredLength = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new RequestBodyTooLargeError(maxBytes);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    totalBytes += buffer.length;
    if (totalBytes > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes);
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}
