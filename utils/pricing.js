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

function positivePrices(items) {
  return (items || [])
    .map((item) => Number(item?.price))
    .filter((p) => Number.isFinite(p) && p > 0);
}

/** Mean catalog unit price. 0 when nothing matches. */
export function averageUnitPrice(items) {
  const prices = positivePrices(items);
  if (!prices.length) return 0;
  return prices.reduce((sum, p) => sum + p, 0) / prices.length;
}

function itemsOfType(inventory, types) {
  const set = new Set(types);
  return (inventory || []).filter((item) =>
    set.has(String(item?.type || "").toLowerCase()),
  );
}

export const WASTE_PRICE_SETTING_KEYS = [
  "paint",
  "clear_toner",
  "primer",
  "acetone",
];

/** UI placeholder hints only — never written to inventory. */
export const WASTE_PRICE_UI_PLACEHOLDERS = {
  paint: "55.56",
  clear_toner: "47.19",
  primer: "40",
  acetone: "7.18",
};

export function parseWastePriceSetting(value) {
  if (value == null) return null;
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function inventoryWasteUnitPrices(inventory = []) {
  const skipAcetoneTypes = new Set([
    "paint",
    "custom_paint",
    "primer",
    "clear",
    "precat",
  ]);
  const acetone = (inventory || []).filter((item) => {
    const type = String(item?.type || "").toLowerCase();
    if (skipAcetoneTypes.has(type)) return false;
    const name = String(item?.name || "");
    const id = String(item?.id || "");
    return /acetone/i.test(`${name} ${id}`);
  });
  return {
    paint: averageUnitPrice(itemsOfType(inventory, ["paint"])),
    clear_toner: averageUnitPrice(itemsOfType(inventory, ["clear"])),
    primer: averageUnitPrice(itemsOfType(inventory, ["primer"])),
    acetone: averageUnitPrice(acetone),
  };
}

/**
 * Waste $/gal per bucket: admin settings when set, else inventory averages.
 */
export function resolveWasteUnitPrices(settings = null, inventory = []) {
  const fromInventory = inventoryWasteUnitPrices(inventory);
  if (!settings || typeof settings !== "object") return fromInventory;
  const merged = { ...fromInventory };
  for (const key of WASTE_PRICE_SETTING_KEYS) {
    const override = parseWastePriceSetting(settings[key]);
    if (override != null) merged[key] = override;
  }
  return merged;
}

/** @deprecated Prefer resolveWasteUnitPrices(settings, inventory). */
export function wasteCategoryUnitPrices(inventory = [], settings = null) {
  return resolveWasteUnitPrices(settings, inventory);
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
