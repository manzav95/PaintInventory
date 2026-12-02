/** Default unit price when blank / missing on save. */
export const DEFAULT_UNIT_PRICE = 55.56;

/**
 * Resolve a unit price for save. Blank / null / invalid → default.
 * Explicit 0 is kept as 0.
 */
export function resolveUnitPrice(value) {
  if (value == null) return DEFAULT_UNIT_PRICE;
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "" || raw === undefined) return DEFAULT_UNIT_PRICE;
  const n = Number(raw);
  if (Number.isNaN(n) || n < 0) return DEFAULT_UNIT_PRICE;
  return n;
}

export function formatCurrency(amount) {
  const n = Number(amount);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

/** Stock acetone drums are 55 gal when unit_label does not specify otherwise. */
export const WASTE_DRUM_GALLONS_DEFAULT = 55;

/**
 * Normalize stored item.price to $/gal for waste math.
 * Most SKUs store $/gal; when unit_label mentions a drum, divide by drum size.
 */
export function itemPricePerGallonForWaste(item) {
  const price = Number(item?.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const label = String(item?.unit_label || "").trim().toLowerCase();
  if (!label || !/\bdrum\b/.test(label)) return price;
  const m = label.match(/(\d+(?:\.\d+)?)\s*-?\s*gal/);
  const drumGal =
    m && Number.isFinite(Number(m[1])) && Number(m[1]) > 0
      ? Number(m[1])
      : WASTE_DRUM_GALLONS_DEFAULT;
  return price / drumGal;
}

function positivePrices(items) {
  return (items || [])
    .map((item) => itemPricePerGallonForWaste(item))
    .filter((p) => Number.isFinite(p) && p > 0);
}

/** Mean catalog unit price ($/gal). 0 when nothing matches. */
export function averageUnitPrice(items) {
  const prices = positivePrices(items);
  if (!prices.length) return 0;
  return prices.reduce((sum, p) => sum + p, 0) / prices.length;
}

const COATING_TYPES = new Set([
  "paint",
  "custom_paint",
  "precat",
  "primer",
  "clear",
  "stain",
  "custom_stain",
  "dye",
]);

/** Inventory rows that should contribute to the acetone waste $/gal average. */
export function isAcetoneWasteInventoryItem(item) {
  if (!item) return false;
  const type = String(item?.type || "").toLowerCase();
  if (COATING_TYPES.has(type)) return false;
  const name = String(item?.name || "").trim();
  const id = String(item?.id || "").trim();
  if (/^acetone$/i.test(name) || /^acetone$/i.test(id)) return true;
  if (/^acetone\b/i.test(name) || /^acetone\b/i.test(id)) return true;
  if (type === "catalyst" && /acetone/i.test(`${name} ${id}`)) return true;
  return /acetone/i.test(`${name} ${id}`);
}

function itemsOfType(inventory, types) {
  const set = new Set(types);
  return (inventory || []).filter((item) =>
    set.has(String(item?.type || "").toLowerCase()),
  );
}

/**
 * $/gal for waste buckets, from inventory unit prices of the matching type.
 * Acetone: solvent/catalyst SKUs only (paint/custom names are not blended in).
 */
export function wasteCategoryUnitPrices(inventory = []) {
  const acetone = (inventory || []).filter(isAcetoneWasteInventoryItem);
  return {
    paint: averageUnitPrice(itemsOfType(inventory, ["paint", "custom_paint"])),
    clear_toner: averageUnitPrice(itemsOfType(inventory, ["clear"])),
    primer: averageUnitPrice(itemsOfType(inventory, ["primer"])),
    acetone: averageUnitPrice(acetone),
  };
}

export function wasteTotalsDollars(totals, prices) {
  if (!totals || !prices) return 0;
  const keys = ["paint", "clear_toner", "primer", "acetone"];
  return keys.reduce((sum, key) => {
    const gal = Number(totals[key]) || 0;
    const unit = Number(prices[key]) || 0;
    return sum + gal * unit;
  }, 0);
}

export function findInventoryItem(inventory, { itemId, colorName } = {}) {
  const list = Array.isArray(inventory) ? inventory : [];
  const id = itemId != null ? String(itemId).trim() : "";
  if (id) {
    const byId = list.find((item) => String(item.id) === id);
    if (byId) return byId;
  }
  const name = String(colorName || "").trim().toLowerCase();
  if (!name) return null;
  return (
    list.find((item) => String(item.name || "").trim().toLowerCase() === name) ||
    null
  );
}

/** Gallon qty × that item's unit price. */
export function usageRowDollars(row, inventory) {
  const gal = Number(row?.qty_gallons) || 0;
  if (gal <= 0) return 0;
  const item = findInventoryItem(inventory, {
    itemId: row?.item_id,
    colorName: row?.color_name,
  });
  const price = Number(item?.price);
  if (!Number.isFinite(price) || price <= 0) return 0;
  return gal * price;
}
