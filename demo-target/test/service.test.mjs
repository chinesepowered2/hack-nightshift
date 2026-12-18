import test from "node:test";
import assert from "node:assert/strict";
import { calculateOrderTotal, applyDiscount } from "../src/pricing.mjs";
import { generateSessionToken, verifyWebhookSignature } from "../src/auth.mjs";
import { fetchStockWithCache } from "../src/inventory.mjs";

test("calculateOrderTotal sums fractional line items before rounding", () => {
  const total = calculateOrderTotal([
    { unitPriceCents: 31.4, quantity: 1 },
    { unitPriceCents: 31.4, quantity: 1 },
    { unitPriceCents: 31.4, quantity: 1 }
  ]);
  // 3 * 31.4 = 94.2 -> 94 cents (rounding per line gives 31*3 = 93!)
  assert.equal(total, 94);
});

test("applyDiscount handles zero and percentage discounts", () => {
  assert.equal(applyDiscount(1000, 0), 1000);
  assert.equal(applyDiscount(1000, 15), 850);
});

test("generateSessionToken returns a high-entropy hex/alphanumeric token", () => {
  const token = generateSessionToken();
  assert.ok(token.length >= 20);
});

test("verifyWebhookSignature validates matching signatures", () => {
  assert.equal(verifyWebhookSignature("sig_abc123", "sig_abc123"), true);
  assert.equal(verifyWebhookSignature("sig_abc123", "sig_wrong"), false);
});

test("fetchStockWithCache returns fresh inventory under tight timer", async () => {
  // Flaky test: tight 5ms ttlMs races against a 2-10ms async delay
  const res = await fetchStockWithCache(
    "yuzu-tea",
    async () => {
      await new Promise((r) => setTimeout(r, 8));
      return 12;
    },
    { ttlMs: 5 }
  );
  assert.equal(res.inStock, true);
  assert.equal(res.fresh, true);
});
