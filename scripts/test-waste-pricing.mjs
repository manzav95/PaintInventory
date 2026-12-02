/**
 * Assert waste drum $/gal uses stock type averages (paint excludes custom_paint).
 * Run: node scripts/test-waste-pricing.mjs
 */
import { wasteCategoryUnitPrices } from "../utils/pricing.js";

function approx(a, b, eps = 0.01) {
  return Math.abs(a - b) <= eps;
}

const mockInventory = [
  { id: "p1", name: "Stock white", type: "paint", price: 55.56 },
  { id: "p2", name: "Stock gray", type: "paint", price: 55.56 },
  { id: "c1", name: "#4401 Custom", type: "custom_paint", price: 312.5 },
  { id: "c2", name: "#4402 Custom", type: "custom_paint", price: 189.0 },
  { id: "cl1", name: "Clear coat", type: "clear", price: 47.19 },
  { id: "pr1", name: "Primer", type: "primer", price: 40 },
  { id: "a1", name: "Acetone", type: "catalyst", price: 28.5 },
];

const rates = wasteCategoryUnitPrices(mockInventory);
let failed = 0;

function assert(label, ok) {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    failed += 1;
  } else {
    console.log(`ok: ${label}`);
  }
}

assert("paint === 55.56 (custom_paint excluded)", approx(rates.paint, 55.56));
assert("clear_toner === 47.19", approx(rates.clear_toner, 47.19));
assert("primer === 40", approx(rates.primer, 40));
assert("acetone === 28.5", approx(rates.acetone, 28.5));

// Former bug: paint + custom_paint mean would be ~152 with skewed custom prices.
const withOnlyCustom = wasteCategoryUnitPrices([
  { type: "custom_paint", price: 200 },
  { type: "paint", price: 55.56 },
]);
assert(
  "paint not blended with custom_paint",
  approx(withOnlyCustom.paint, 55.56),
);

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}

console.log("\nComputed rates from shop fixture:");
console.log(
  JSON.stringify(
    {
      paint: rates.paint,
      clear_toner: rates.clear_toner,
      primer: rates.primer,
      acetone: rates.acetone,
    },
    null,
    2,
  ),
);