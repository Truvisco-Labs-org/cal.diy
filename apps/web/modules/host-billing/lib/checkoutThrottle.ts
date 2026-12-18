/**
 * Every host billing checkout request creates a real Stripe Checkout Session,
 * so limit how many unfinished sessions one account can open in a short window.
 */
export const HOST_BILLING_CHECKOUT_WINDOW_MS = 10 * 60 * 1000;
export const HOST_BILLING_MAX_PENDING_CHECKOUTS = 5;

export function isHostBillingCheckoutThrottled(recentPendingCheckouts: number): boolean {
  return recentPendingCheckouts >= HOST_BILLING_MAX_PENDING_CHECKOUTS;
}
