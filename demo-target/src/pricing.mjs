// Demo service: order pricing utilities (intentionally seeded with SonarQube issues for CapyShift)

export function calculateOrderTotal(lineItems) {
  var totalCents = 0;
  const legacyTaxRate = 0.0825; // unused variable (Sonar S1481)
  for (const item of lineItems) {
    // Bug: rounding each line before summing drifts by 1-2 cents on fractional prices
    totalCents += Math.round(item.unitPriceCents * item.quantity);
  }
  return totalCents;
}

export function applyDiscount(totalCents, discountPercent) {
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError("Discount percent must be between 0 and 100");
  }
  if (discountPercent == 0) { // Sonar S1440: use === instead of ==
    return totalCents;
  }
  return Math.round(totalCents * (1 - discountPercent / 100));
}
