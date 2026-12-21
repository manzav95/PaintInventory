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
const dayMs = 86400000;
function priority(r) {
  return r.late || r.atRisk ? 0.5 : r.rank;
}
function scheduleRisk(
  master,
  inventory,
  lines,
  { today = master.date, done = () => false } = {},
) {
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
    const job =
      (row.work ? "WO " : "") +
      row.job +
      (row.part && !row.work ? "-" + row.part : "");
    const seen = new Set();
    function add(risk) {
      if (seen.has(risk.id)) return;
      seen.add(risk.id);
      const next = {
        ...risk,
        job,
        day: row.day,
        days,
        start: row.start,
        work: row.work,
        qa: row.qa,
      };
      if (!risks.has(risk.id)) risks.set(risk.id, []);
      risks.get(risk.id).push(next);
    }
    for (const name of row.finish.split(",").map((v) => v.trim())) {
      if (!name || /^(none|unfinished|multiple|mutliple)$/i.test(name))
        continue;
      const key = normalize(name).replace(/^custom(?=[134]\d{3}$)/, "");
      if (key === "swag")
        add({
          id: "check:accentglaze",
          name: "SWAG · Accent glaze",
          rank: 4,
          qty: null,
        });
      const matches = index.get(aliases.get(key) || key) || [];
      const item = matches.length === 1 ? matches[0] : null;
      if (
        /^1\d{3}$/.test(key) &&
        item?.type !== "stain" &&
        row.codes?.includes(key)
      ) {
        const sample = row.work
          ? "Work order"
          : done(row, key)
            ? "Ready"
            : row.day < 0
              ? "Upcoming"
              : "Sample needed";
        add({
          id: "sample:" + key,
          name: "#" + key,
          qty: null,
          rank: sample === "Sample needed" ? 2 : 5,
          sample,
        });
        continue;
      }
      const valid =
        item && item.quantity != null && Number.isFinite(Number(item.quantity));
      const qty = valid ? Number(item.quantity) : null;
      const min = item?.minQuantity ?? 30;
      const lead = item
        ? ["custom_paint", "custom_stain", "stain"].includes(item.type)
          ? 7
          : 3
        : null;
      const pending = lines.filter(
        (l) =>
          item &&
          l.item_id === item.id &&
          l.quantity > l.received_quantity &&
          (!custom.test(item.type) || jobMatches(l.job_name, row)),
      );
      const incoming = pending.reduce(
        (n, l) => n + (l.quantity - l.received_quantity),
        0,
      );
      const eta = Math.min(
        ...pending
          .map(
            (l) =>
              Date.parse(l.placed) + (Number(l.lead_time_days) || lead) * dayMs,
          )
          .filter(Number.isFinite),
      );
      const due = Number.isFinite(eta)
        ? new Date(eta).toISOString().slice(0, 10)
        : null;
      const late = due ? Math.max(0, (Date.parse(today) - eta) / dayMs) : 0;
      const atRisk =
        !!due &&
        !late &&
        qty === 0 &&
        eta > Date.parse(master.date) + days * dayMs;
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
      add({
        id,
        due,
        late,
        atRisk,
        itemId: item?.id,
        name: item?.name || name,
        rank,
        qty,
        min,
        lead,
        days,
        incoming,
      });
    }
  }
  const compare = (a, b) =>
    priority(a) - priority(b) ||
    a.days - b.days ||
    a.name.localeCompare(b.name);
  return {
    date: master.date,
    stale: master.stale,
    rows: [...risks.values()]
      .map((group) => {
        group.sort(compare);
        const jobs = group.map(
          ({ job, day, qa, work, sample, due, late, atRisk, incoming }) => ({
            job,
            day,
            qa,
            work,
            sample,
            due,
            late,
            atRisk,
            incoming,
          }),
        );
        return { ...group[0], jobs };
      })
      .sort(compare),
  };
}
module.exports = { scheduleRisk };
