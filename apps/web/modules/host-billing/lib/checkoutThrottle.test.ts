import { describe, expect, it } from "vitest";
import {
  HOST_BILLING_CHECKOUT_WINDOW_MS,
  HOST_BILLING_MAX_PENDING_CHECKOUTS,
  isHostBillingCheckoutThrottled,
} from "./checkoutThrottle";

describe("host billing checkout throttle", () => {
  it("allows a checkout below the pending limit", () => {
    expect(isHostBillingCheckoutThrottled(0)).toBe(false);
    expect(isHostBillingCheckoutThrottled(HOST_BILLING_MAX_PENDING_CHECKOUTS - 1)).toBe(false);
  });

  it("blocks a checkout at or above the pending limit", () => {
    expect(isHostBillingCheckoutThrottled(HOST_BILLING_MAX_PENDING_CHECKOUTS)).toBe(true);
    expect(isHostBillingCheckoutThrottled(HOST_BILLING_MAX_PENDING_CHECKOUTS + 10)).toBe(true);
  });

  it("counts only the last ten minutes", () => {
    expect(HOST_BILLING_CHECKOUT_WINDOW_MS).toBe(10 * 60 * 1000);
  });
});
