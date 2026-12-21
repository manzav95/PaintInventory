"use strict";
const normalize = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const custom = /^custom_/;
// Schedule shorthand is specific to the shop. Never infer it from initials.
const aliases = new Map([
  ["ub", "ultimateblack"],
  ["sg", "stoningtongray"],
  ["c", "clear20"],
  ["mt", "montpelier"],
  ["swag", "swisscoffee"],
  ["su", "superwhite"],
  ["sw", "southwestcherry"],
  ["swc", "southwestcherry"],
  ["swswc", "southwestcherry"],
  ["southwesterncherry", "southwestcherry"],
  ["c10", "clear10"],
  ["wd", "whitedove"],
  ["sc", "swisscoffee"],
  ["nw", "newworld"],
  ["ss", "stormysky"],
]);
function keys(item) {
  const result = [item.name, item.color_label].filter(Boolean).map(normalize);
  const code = item.name.match(/(?:^#?|\(#)([134]\d{3})\)?$/)?.[1];
  if (code) result.push(code);
  if (item.type === "stain")
    result.push(normalize(item.name.replace(/\s*\(#\d+\)$/, "")));
  if (item.type === "clear")
    result.push(normalize(item.name.replace(/sheen$/i, "")));
  return new Set(result);
}
function jobMatches(job, row) {
  const key = normalize(job).replace(/^(?:job|wo)/, "");
  return (
    !key ||
    [
      row.job,
      row.job + (row.part || ""),
      row.parent,
      row.parent?.split("-")[0],
    ].some((v) => normalize(v) === key)
  );
}
function scheduleRisk(master, inventory, lines) {
  const index = new Map();
  for (const item of inventory) {
    for (const k of keys(item))
      if (k) index.set(k, [...(index.get(k) || []), item]);
  }
  const risks = new Map();
  for (const row of master.rows) {
    if (row.job === "999" || !row.qa.some((v) => v !== null && v < 100))
      continue;
    const started = row.qa.some((v) => v > 0);
    const untilStart = Math.max(
      0,
      Math.round((Date.parse(row.start) - Date.parse(master.date)) / 86400000),
    );
    const days = started
      ? 0
      : row.day <= 0
        ? untilStart + (row.work ? 0 : 3)
        : row.work
          ? 0
          : Math.max(0, 4 - row.day);
    for (const name of row.finish.split(",").map((v) => v.trim())) {
      if (!name || /^(none|unfinished|multiple|mutliple)$/i.test(name))
        continue;
      const key = normalize(name).replace(/^custom(?=[134]\d{3}$)/, "");
      if (key === "swag") {
        const id = "check:accentglaze";
        if (!risks.has(id) || days < risks.get(id).days)
          risks.set(id, {
            id,
            name: "SWAG · Accent glaze",
            rank: 4,
            qty: null,
            days,
            job: row.job,
            work: row.work,
            start: row.start,
            day: row.day,
          });
      }
      const matches = index.get(aliases.get(key) || key) || [];
      const item = matches.length === 1 ? matches[0] : null;
      const job =
        (row.work ? "WO " : "") +
        row.job +
        (row.part && !row.work ? "-" + row.part : "");
      const valid =
        item && item.quantity != null && Number.isFinite(Number(item.quantity));
      const qty = valid ? Number(item.quantity) : null;
      const min = item?.minQuantity ?? 30;
      const lead = item
        ? ["custom_paint", "custom_stain", "stain"].includes(item.type)
          ? 7
          : 3
        : null;
      const incoming = item
        ? lines
            .filter(
              (l) =>
                l.item_id === item.id &&
                (!custom.test(item.type) || jobMatches(l.job_name, row)),
            )
            .reduce(
              (n, l) => n + Math.max(0, l.quantity - l.received_quantity),
              0,
            )
        : 0;
      const rank = !valid
        ? 4
        : qty <= 0
          ? incoming > 0
            ? 3
            : days <= lead
              ? 0
              : 1
          : qty < min
            ? 2
            : 5;
      const id = item ? "item:" + item.id : "check:" + key;
      const next = {
        id,
        itemId: item?.id,
        name: item?.name || name,
        rank,
        qty,
        min,
        lead,
        days,
        incoming,
        job,
        day: row.day,
        start: row.start,
        work: row.work,
      };
      const old = risks.get(id);
      if (!old || rank < old.rank || (rank === old.rank && days < old.days))
        risks.set(id, next);
    }
  }
  return {
    date: master.date,
    stale: master.stale,
    rows: [...risks.values()].sort(
      (a, b) =>
        a.rank - b.rank || a.days - b.days || a.name.localeCompare(b.name),
    ),
  };
}
module.exports = { scheduleRisk };
