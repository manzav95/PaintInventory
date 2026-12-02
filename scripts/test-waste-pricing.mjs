/**
 * Waste $/gal: resolveWasteUnitPrices with settings override + inventory fallback.
 * Run: node scripts/test-waste-pricing.mjs
 */
import {
  resolveWasteUnitPrices,
  parseWastePriceSetting,
} from "../utils/pricing.js";

function approx(a, b, eps = 0.01) {
  return Math.abs(a - b) <= eps;
}

let failed = 0;
function assert(label, ok) {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    failed += 1;
  } else {
    console.log(`ok: ${label}`);
  }
}

const shopFixture = [
  { id: "p1", name: "Stock white", type: "paint", price: 55.56 },
  { id: "p2", name: "Stock gray", type: "paint", price: 55.56 },
  { id: "c1", name: "#4401 Custom", type: "custom_paint", price: 312.5 },
  {
    id: "c2",
    name: "Espresso Acetone Wash",
    type: "custom_paint",
    price: 189.0,
  },
  { id: "cl1", name: "Clear coat", type: "clear", price: 47.19 },
  { id: "pr1", name: "Primer", type: "primer", price: 40 },
  { id: "a1", name: "Acetone", type: "catalyst", price: 7.18 },
];

const rates = resolveWasteUnitPrices(null, shopFixture);
assert("fallback paint excludes custom_paint", approx(rates.paint, 55.56));
assert("fallback acetone SKU", approx(rates.acetone, 7.18));
assert("fallback clear_toner", approx(rates.clear_toner, 47.19));
assert("fallback primer", approx(rates.primer, 40));

assert(
  "custom name acetone does not affect acetone fallback",
  approx(
    resolveWasteUnitPrices(null, [
      { id: "a1", name: "Acetone", type: "catalyst", price: 7.18 },
      {
        id: "c2",
        name: "Espresso Acetone Wash",
        type: "custom_paint",
        price: 189.0,
      },
    ]).acetone,
    7.18,
  ),
);

assert("parseWastePriceSetting blank", parseWastePriceSetting("") === null);
assert("parseWastePriceSetting valid", parseWastePriceSetting("12.5") === 12.5);

const withSettings = resolveWasteUnitPrices(
  { paint: 60, clear_toner: null, primer: "", acetone: 8 },
  shopFixture,
);
assert("settings override paint", approx(withSettings.paint, 60));
assert(
  "blank setting uses inventory clear_toner",
  approx(withSettings.clear_toner, 47.19),
);
assert("settings override acetone", approx(withSettings.acetone, 8));

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}

console.log("\nResolved rates (no settings):");
console.log(JSON.stringify(rates, null, 2));
