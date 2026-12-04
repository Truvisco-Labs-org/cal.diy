import process from "node:process";
import type { PrismaClient } from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/client";

/** Price of one additional event type in the smallest currency unit. */
export const HOST_EVENT_TYPE_PRICE_CENTS = 100;
export const HOST_EVENT_TYPE_CURRENCY = "usd";
export const HOST_EVENT_TYPE_CHECKOUT_PURPOSE = "host_event_type_credit";

type HostEventCheckoutSession = {
  mode?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  metadata?: { purpose?: string | null } | null;
};

/**
 * A Checkout Session only buys a host event type credit when it is a completed
 * one-time payment for exactly one credit in the configured currency. Checking
 * the charged amount stops the webhook from crediting a session that was paid
 * at a different price (discount, stale price, or a session created elsewhere
 * in the same Stripe account).
 */
export function isPaidHostEventTypeCheckout(session: HostEventCheckoutSession): boolean {
  return (
    session.mode === "payment" &&
    session.payment_status === "paid" &&
    session.currency?.toLowerCase() === HOST_EVENT_TYPE_CURRENCY &&
    session.amount_total === HOST_EVENT_TYPE_PRICE_CENTS &&
    session.metadata?.purpose === HOST_EVENT_TYPE_CHECKOUT_PURPOSE
  );
}

export class HostEventPaymentRequiredError extends Error {
  constructor() {
    super("HOST_EVENT_PAYMENT_REQUIRED");
  }
}

export async function createHostEventType<T>(
  prisma: PrismaClient,
  userId: number,
  create: (transaction: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (process.env.HOST_EVENT_BILLING_ENABLED !== "true") {
    return create(prisma);
  }

  return prisma.$transaction(async (transaction) => {
    const existingEventTypes = await transaction.eventType.count({ where: { userId } });
    await transaction.hostEventBilling.upsert({
      where: { userId },
      create: { userId, freeCreationUsed: existingEventTypes > 0 },
      update: {},
    });

    const freeCreation = await transaction.hostEventBilling.updateMany({
      where: { userId, freeCreationUsed: false },
      data: { freeCreationUsed: true },
    });
    if (freeCreation.count === 0) {
      const paidCreation = await transaction.hostEventBilling.updateMany({
        where: { userId, credits: { gt: 0 } },
        data: { credits: { decrement: 1 } },
      });
      if (paidCreation.count === 0) {
        throw new HostEventPaymentRequiredError();
      }
    }

    return create(transaction);
  });
}
