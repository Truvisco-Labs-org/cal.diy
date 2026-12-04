import process from "node:process";
import {
  HOST_EVENT_TYPE_CHECKOUT_PURPOSE,
  isPaidHostEventTypeCheckout,
} from "@calcom/features/eventtypes/lib/hostEventBilling";
import { prisma } from "@calcom/prisma";
import type { NextApiRequest, NextApiResponse } from "next";
import Stripe from "stripe";
import { readRequestBody, RequestBodyTooLargeError } from "../../../modules/host-billing/lib/readRequestBody";

export const config = { api: { bodyParser: false } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const secretKey = process.env.HOST_BILLING_STRIPE_SECRET_KEY;
  const webhookSecret = process.env.HOST_BILLING_STRIPE_WEBHOOK_SECRET;
  const signature = req.headers["stripe-signature"];
  if (!secretKey || !webhookSecret || !signature || Array.isArray(signature)) {
    return res.status(503).end();
  }

  let body: Buffer;
  try {
    body = await readRequestBody(req);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return res.status(413).end();
    throw error;
  }

  const stripe = new Stripe(secretKey, { apiVersion: "2020-08-27" });
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch {
    return res.status(400).end();
  }

  if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
    const charge = event.data.object as Stripe.Charge | Stripe.Dispute;
    const paymentIntent = charge.payment_intent;
    if (!paymentIntent || typeof paymentIntent !== "string") return res.status(200).end();
    if (
      event.type === "charge.refunded" &&
      (charge as Stripe.Charge).amount_refunded < (charge as Stripe.Charge).amount
    )
      return res.status(200).end();
    await prisma.$transaction(async (transaction) => {
      await transaction.hostEventRefund.upsert({
        where: { stripePaymentIntentId: paymentIntent },
        create: { stripePaymentIntentId: paymentIntent },
        update: {},
      });
      const purchase = await transaction.hostEventPurchase.findUnique({
        where: { stripePaymentIntentId: paymentIntent },
        select: { userId: true, status: true },
      });
      if (!purchase || purchase.status === "refunded") return;
      const revoked = await transaction.hostEventPurchase.updateMany({
        where: { stripePaymentIntentId: paymentIntent, status: purchase.status },
        data: { status: "refunded" },
      });
      if (revoked.count === 0 || purchase.status !== "paid") return;
      await transaction.hostEventBilling.updateMany({
        where: { userId: purchase.userId, credits: { gt: 0 } },
        data: { credits: { decrement: 1 } },
      });
    });
    return res.status(200).end();
  }

  if (
    event.type !== "checkout.session.completed" &&
    event.type !== "checkout.session.async_payment_succeeded"
  ) {
    return res.status(200).end();
  }
  const checkout = event.data.object as Stripe.Checkout.Session;
  if (!isPaidHostEventTypeCheckout(checkout)) {
    // A session created for this purpose but paid on other terms (coupon, tax,
    // price change) is ignored, so surface it instead of dropping it silently.
    if (checkout.metadata?.purpose === HOST_EVENT_TYPE_CHECKOUT_PURPOSE) {
      console.warn("Ignoring host billing checkout that does not match the credit terms", {
        sessionId: checkout.id,
        mode: checkout.mode,
        paymentStatus: checkout.payment_status,
        amountTotal: checkout.amount_total,
        currency: checkout.currency,
      });
    }
    return res.status(200).end();
  }

  try {
    await prisma.$transaction(async (transaction) => {
      let purchase = await transaction.hostEventPurchase.findUnique({
        where: { stripeCheckoutSessionId: checkout.id },
        select: { userId: true, status: true },
      });
      if (!purchase) {
        // /api/host-billing/checkout records the purchase only after Stripe
        // creates the session. If that insert failed, the payment is real but
        // the row is missing and every retry would fail forever. Recover the
        // owner from the client_reference_id this service sets on the session.
        const recoveredUserId = Number(checkout.client_reference_id);
        if (!Number.isInteger(recoveredUserId) || recoveredUserId <= 0) {
          throw new Error("Checkout purchase is not recorded yet");
        }
        purchase = await transaction.hostEventPurchase.create({
          data: { userId: recoveredUserId, stripeCheckoutSessionId: checkout.id },
          select: { userId: true, status: true },
        });
      }
      if (purchase.status === "paid" || purchase.status === "refunded") return;

      const paymentIntent = typeof checkout.payment_intent === "string" ? checkout.payment_intent : null;
      const refunded = paymentIntent
        ? await transaction.hostEventRefund.findUnique({
            where: { stripePaymentIntentId: paymentIntent },
            select: { stripePaymentIntentId: true },
          })
        : null;
      if (refunded) {
        await transaction.hostEventPurchase.updateMany({
          where: { stripeCheckoutSessionId: checkout.id, status: "pending" },
          data: { status: "refunded", stripePaymentIntentId: paymentIntent },
        });
        return;
      }

      const applied = await transaction.hostEventPurchase.updateMany({
        where: { stripeCheckoutSessionId: checkout.id, status: "pending" },
        data: {
          status: "paid",
          paidAt: new Date(),
          stripePaymentIntentId: paymentIntent,
        },
      });
      if (applied.count === 0) return;
      await transaction.hostEventBilling.upsert({
        where: { userId: purchase.userId },
        create: { userId: purchase.userId, credits: 1 },
        update: { credits: { increment: 1 } },
      });
    });
  } catch {
    return res.status(503).end();
  }
  return res.status(200).end();
}
