const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scheduleRisk } = require("../server/scheduleRisk");
const base = {
  job: "60001",
  day: 1,
  start: "2026-12-16",
  finish: "Custom 4427",
  qa: [0, null, 0],
};
const item = {
  id: "c",
  name: "#4427",
  type: "custom_paint",
  quantity: 0,
  minQuantity: 2,
};
const line = {
  item_id: "c",
  quantity: 4,
  received_quantity: 2,
  job_name: "60001",
};
const run = (r = {}, i = {}, lines = []) =>
  scheduleRisk(
    { rows: [{ ...base, ...r }], date: "2026-12-16" },
    [{ ...item, ...i }],
    lines,
  ).rows[0];
test("lead times include the order deadline, not every future date", () => {
  for (const [type, name, finish, lead] of [
    ["paint", "White Dove", "White Dove", 3],
    ["clear", "Clear - 10 Sheen", "Clear 10", 3],
    ["stain", "Sand (#1443)", "Sand", 7],
    ["custom_stain", "#1348", "Custom 1348", 7],
    ["custom_paint", "#4427", "Custom 4427", 7],
  ]) {
    const days = lead - 3;
    const r = { finish, day: 0, start: "2026-12-" + (16 + days) };
    assert.equal(run(r, { type, name }).rank, 0);
    assert.equal(
      run({ ...r, start: "2026-12-" + (17 + days) }, { type, name }).rank,
      1,
    );
  }
});
test("only outstanding relevant orders cover custom colors", () => {
  assert.equal(run({}, {}, [line]).incoming, 2);
  assert.equal(run({}, {}, [line]).rank, 3);
  assert.equal(run({}, {}, [{ ...line, job_name: "61001" }]).rank, 0);
  assert.equal(run({}, {}, [{ ...line, received_quantity: 4 }]).rank, 0);
  assert.equal(
    run({ work: true, job: "123456", parent: "60001-A" }, {}, [line]).rank,
    3,
  );
});
test("ignore samples and completed work, separate low, uncertain and stocked colors", () => {
  assert.equal(run({ job: "999" }), undefined);
  assert.equal(run({ qa: [null, 100, 100] }), undefined);
  assert.equal(run({ finish: "Unfinished" }), undefined);
  assert.equal(run({ finish: "WD" }).rank, 4);
  assert.equal(run({}, { quantity: 1 }).rank, 2);
  assert.equal(run({}, { quantity: 2 }).rank, 5);
  assert.equal(run({ work: true }).days, 0);
});
test("schedule shorthand resolves to inventory and groups duplicate names", () => {
  const stock = [
    ["Super White", "paint"],
    ["Southwest Cherry", "stain"],
    ["Clear - 10 Sheen", "clear"],
    ["White Dove", "paint"],
    ["Swiss Coffee", "paint"],
    ["New World", "stain"],
    ["Stormy Sky", "paint"],
  ].map(([name, type], id) => ({ name, type, id, quantity: 0 }));
  const finish =
    "SU, SW, SWC, SW/SWC, Southwestern Cherry, C-10, Clear 10, WD, SC, NW, SS";
  const { rows } = scheduleRisk(
    { rows: [{ ...base, finish }], date: base.start },
    stock,
    [],
  );
  assert.equal(rows.length, stock.length);
  assert.ok(rows.every((r) => r.rank === 0));
  assert.equal(run({ finish: "SW" }, stock[0]).rank, 4);
  assert.equal(run({ finish: "SW" }, stock[1]).lead, 7);
  assert.equal(run({ finish: "SU" }, stock[0]).lead, 3);
});
test("shop-specific ambiguous abbreviations", () => {
  for (const [finish, name] of [
    ["UB", "Ultimate Black"],
    ["SG", "Stonington Gray"],
    ["C", "Clear - 20 Sheen"],
    ["MT", "Montpelier"],
    ["SWAG", "Swiss Coffee"],
  ]) {
    assert.equal(
      run({ finish }, { name, type: finish === "C" ? "clear" : "paint" }).rank,
      0,
    );
  }
  assert.equal(
    run({ finish: "Clear" }, { name: "Clear - 20 Sheen", type: "clear" }).rank,
    4,
  );
});
