/**
 * Waste drum $/gal from inventory averages.
 * Run: node scripts/test-waste-pricing.mjs
 */
import {
  wasteCategoryUnitPrices,
  itemPricePerGallonForWaste,
} from "../utils/pricing.js";

function approx(a, b, eps = 0.01) {
  return Math.abs(a - b) <= eps;
}

function assert(label, ok) {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    return 1;
  }
  console.log(`ok: ${label}`);
  return 0;
}

let failed = 0;
const fail = (label, ok) => {
  failed += assert(label, ok);
};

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

const rates = wasteCategoryUnitPrices(shopFixture);

fail(
  "paint mean includes custom_paint (current main behavior)",
  approx(rates.paint, (55.56 + 55.56 + 312.5 + 189) / 4),
);
fail("acetone uses only Acetone SKU", approx(rates.acetone, 7.18));
fail("clear_toner", approx(rates.clear_toner, 47.19));
fail("primer", approx(rates.primer, 40));

const acetoneOnly = wasteCategoryUnitPrices([
  { id: "a1", name: "Acetone", type: "catalyst", price: 7.18 },
  {
    id: "c2",
    name: "Espresso Acetone Wash",
    type: "custom_paint",
    price: 189.0,
  },
]);
fail(
  "custom_paint with acetone in the name does not affect acetone rate",
  approx(acetoneOnly.acetone, 7.18),
);

const drumAcetone = wasteCategoryUnitPrices([
  {
    id: "a1",
    name: "Acetone",
    type: "catalyst",
    price: 394.9,
    unit_label: "55 gal drum",
  },
]);
fail(
  "drum unit_label converts to $/gal for waste",
  approx(drumAcetone.acetone, 394.9 / 55),
);
fail(
  "itemPricePerGallonForWaste drum helper",
  approx(
    itemPricePerGallonForWaste({
      price: 394.9,
      unit_label: "55 gal drum",
    }),
    394.9 / 55,
  ),
);

if (failed) {
  console.error(`\n${failed} assertion(s) failed`);
  process.exit(1);
}

console.log("\nRates from shop fixture (main paint blending):");
console.log(JSON.stringify(rates, null, 2));