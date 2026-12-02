/**
 * Print top custom_paint unit prices from the live Postgres items table.
 *
 * Usage (Render shell or local with env):
 *   DATABASE_URL='postgres://...' node scripts/list-custom-paint-prices.mjs
 * Optional: LIMIT=25 MIN_PRICE=100
 */
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pg = (() => {
  try {
    return require("pg");
  } catch {
    return require("../server/node_modules/pg");
  }
})();

const limit = Math.max(1, Number(process.env.LIMIT) || 15);
const minPrice = Number(process.env.MIN_PRICE);
const min =
  Number.isFinite(minPrice) && minPrice >= 0 ? minPrice : 0;

const url = process.env.DATABASE_URL || process.env.DATABASE_URL_EXTERNAL;
if (!url) {
  console.error(
    "Set DATABASE_URL (or DATABASE_URL_EXTERNAL) to query production items.",
  );
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });

const sql = `
  SELECT id, name, price, unit_label, quantity
  FROM items
  WHERE lower(COALESCE(type, '')) = 'custom_paint'
    AND price IS NOT NULL
    AND price > $1
  ORDER BY price DESC
  LIMIT $2
`;

try {
  const { rows } = await pool.query(sql, [min, limit]);
  if (!rows.length) {
    console.log(
      `No custom_paint rows with price > ${min}. Try lowering MIN_PRICE.`,
    );
  } else {
    console.log(`custom_paint with price > $${min} (top ${limit}):\n`);
    console.log("id\tname\tprice\tunit_label\tquantity");
    for (const r of rows) {
      console.log(
        [
          r.id,
          (r.name || "").replace(/\t/g, " "),
          r.price,
          r.unit_label || "",
          r.quantity ?? "",
        ].join("\t"),
      );
    }
  }
} finally {
  await pool.end();
}