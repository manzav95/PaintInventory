const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const {
  parseMaster,
  linkedOrders,
  sampleEligible,
} = require("../server/finishingSchedule");
const { registerFinishing, sampleKey } = require("../server/finishingRoutes");
const { plan, paintStatus } = require("../utils/finishingPlan");

const base = {
  job: "45640",
  part: "R",
  day: 0,
  start: "2026-12-22",
  material: "Alder",
  codes: ["1348"],
  qa: [0, null, 0],
};
test("paint matches require a color and exact job, including job part", () => {
  const line = {
    item_name: "Custom 4450",
    job_name: "45640-R",
    quantity: 3,
    received_quantity: 3,
    po_number: "1",
  };
  const lines = [
    line,
    { ...line, job_name: "45640-B" },
    { ...line, item_name: "44501" },
    { ...line, job_name: "145640" },
  ];
  const matches = linkedOrders(base, "4450", lines);
  assert.equal(matches.length, 1);
  assert.equal(paintStatus(matches), "Received");
  assert.equal(paintStatus([]), "No linked PO");
  assert.equal(
    paintStatus([...matches, { quantity: 3, received: 2 }]),
    "Ordered · pending",
  );
  assert.equal(
    linkedOrders(
      { ...base, job: "106864", parent: "45640-R", work: true },
      "4450",
      lines,
    ).length,
    1,
  );
});
test("Day 4 and carryover require unfinished QA; work orders separate", () => {
  const q = plan([
    { ...base, day: 4 },
    { ...base, day: 4, qa: [100, null, 100] },
    { ...base, day: 6 },
    { ...base, day: 3, qa: [100, 0, null] },
    { ...base, day: 1, work: true },
    { ...base, job: "999" },
    { ...base, day: -1 },
  ]);
  for (const rows of Object.values(q)) assert.equal(rows.length, 1);
});
test("admin alerts and shared sample state exclude WOs, 999s and future jobs", async () => {
  const jobs = [
    base,
    { ...base, job: "999" },
    { ...base, work: true, job: "106864" },
    { ...base, job: "63738", day: -2 },
  ];
  assert.deepEqual(jobs.map(sampleEligible), [true, false, false, false]);
  const date = new Date().toLocaleDateString("sv-SE", {
    timeZone: "America/Los_Angeles",
  });
  let saved = [];
  const pool = {
    async query(sql, args) {
      if (sql.includes("SELECT * FROM finishing_master"))
        return { rows: [{ jobs, report_date: date }] };
      if (sql.includes("SELECT * FROM finishing_samples"))
        return { rows: saved };
      if (sql.includes("INSERT INTO finishing_samples"))
        saved = [{ sample_key: args[0], completed_at: "2026-12-17" }];
      if (sql.includes("DELETE FROM finishing_samples")) saved = [];
      return { rows: [] };
    },
  };
  let get, put, postRefresh;
  registerFinishing(
    {
      use() {},
      get(_, fn) {
        get = fn;
      },
      put(_, fn) {
        put = fn;
      },
      post(path, fn) {
        if (path === "/api/finishing/refresh") postRefresh = fn;
      },
    },
    { pool },
    async () => ({ date, rows: jobs }),
    { scheduleDailyCron: false },
  );
  const req = {
    finisher: { role: "admin", userName: "demo" },
    query: { alerts: "1" },
  };
  let result;
  const res = {
    json(v) {
      result = v;
    },
    status(n) {
      this.code = n;
      return this;
    },
  };
  await get(req, res);
  assert.deepEqual(result.codes, ["1348"]);
  for (const row of jobs.slice(1)) {
    await put(
      { ...req, body: { key: sampleKey(row, "1348"), done: true } },
      res,
    );
    assert.equal(res.code, 409);
    assert.equal(saved.length, 0);
  }
  for (const done of [true, false]) {
    await put({ ...req, body: { key: sampleKey(base, "1348"), done } }, res);
    await get(req, res);
    assert.equal(result.codes.length, done ? 0 : 1);
  }
});
test("PDF with a non-today report date does not replace stored master", async () => {
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: "America/Los_Angeles",
  });
  const jobs = [{ ...base }];
  let masterWrites = 0;
  const pool = {
    async query(sql, args) {
      if (sql.includes("CREATE TABLE")) return { rows: [] };
      if (sql.includes("INSERT INTO finishing_master")) {
        masterWrites++;
        throw new Error("must not upsert stale PDF");
      }
      if (sql.includes("SELECT * FROM finishing_master"))
        return { rows: [{ jobs, report_date: today }] };
      if (sql.includes("ORDER BY report_date DESC LIMIT 1"))
        return { rows: [{ report_date: today }] };
      if (sql.includes("finishing_samples")) return { rows: [] };
      return { rows: [] };
    },
  };
  let getStale;
  registerFinishing(
    {
      use() {},
      get(_, fn) {
        getStale = fn;
      },
      put() {},
      post() {},
    },
    { pool },
    async () => ({ date: "2000-01-01", rows: [{ job: "stale" }] }),
    { scheduleDailyCron: false },
  );
  const req = { finisher: { role: "user" }, query: {} };
  let payload;
  await getStale(req, {
    json(v) {
      payload = v;
    },
    status() {
      return this;
    },
  });
  assert.equal(masterWrites, 0);
  assert.equal(payload.stale, true);
  assert.equal(payload.date, today);
});
test("forced refresh stores a newer master; scheduled refresh keeps today-only", async () => {
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: "America/Los_Angeles",
  });
  const older = "2026-12-17";
  const newer = "2026-12-20";
  const jobs = [{ ...base, job: "100" }];
  const masters = new Map([[older, jobs]]);
  let pdfDate = older;
  const pool = {
    async query(sql, args) {
      if (sql.includes("CREATE TABLE")) return { rows: [] };
      if (sql.includes("ORDER BY report_date DESC LIMIT 1"))
        return {
          rows: masters.size
            ? [
                {
                  report_date: [...masters.keys()].sort().at(-1),
                  jobs: masters.get([...masters.keys()].sort().at(-1)),
                },
              ]
            : [],
        };
      if (sql.includes("INSERT INTO finishing_master")) {
        masters.set(args[0], JSON.parse(args[1]));
        return { rows: [] };
      }
      if (sql.includes("SELECT * FROM finishing_master"))
        return {
          rows: [
            {
              report_date: [...masters.keys()].sort().at(-1),
              jobs: masters.get([...masters.keys()].sort().at(-1)),
            },
          ],
        };
      if (sql.includes("finishing_samples")) return { rows: [] };
      return { rows: [] };
    },
  };
  let get, postRefresh;
  registerFinishing(
    {
      use() {},
      get(_, fn) {
        get = fn;
      },
      put() {},
      post(path, fn) {
        if (path === "/api/finishing/refresh") postRefresh = fn;
      },
    },
    { pool },
    async () => ({ date: pdfDate, rows: jobs }),
    { scheduleDailyCron: false },
  );
  const req = { finisher: { role: "user", userName: "demo" }, query: {} };
  const capture = () => {
    let result;
    return [
      {
        json(v) {
          result = v;
        },
        status(n) {
          this.code = n;
          return this;
        },
        sendStatus(n) {
          this.code = n;
        },
      },
      () => result,
    ];
  };
  const [res0, out0] = capture();
  await get(req, res0);
  assert.equal([...masters.keys()].sort().at(-1), older);
  pdfDate = newer;
  const [res, out] = capture();
  await postRefresh(req, res);
  const refresh = out();
  assert.equal(refresh.date, newer);
  assert.equal(refresh.stale, newer !== today);
  assert.equal([...masters.keys()].sort().at(-1), newer);
  pdfDate = older;
  await postRefresh(req, res);
  assert.equal([...masters.keys()].sort().at(-1), newer);
  pdfDate = today;
  await postRefresh(req, res);
  assert.equal([...masters.keys()].sort().at(-1), today);
  assert.equal(out().stale, false);
});
test("December 22 master parses shifted order column and wrapped jobs", async () => {
  const { date, rows } = await parseMaster(
    fs.readFileSync(
      path.join(
        __dirname,
        "../server/test-fixtures/finishing-master-2026-12-22.pdf",
      ),
    ),
  );
  assert.equal(date, "2026-12-22");
  assert.equal(rows.length, 71);
  assert.ok(rows.some((r) => r.job === "55002" && r.order === "0"));
  assert.equal(rows.find((r) => r.job === "63769")?.order, "31");
});
if (process.argv[2])
  test("December 17 master reconciles all four pages", async () => {
    const { date, rows } = await parseMaster(
      require("fs").readFileSync(process.argv[2]),
    );
    assert.equal(date, "2026-12-17");
    assert.equal(rows.length, 87);
    assert.equal(
      rows.reduce((n, r) => n + r.lf, 0),
      3764,
    );
    assert.equal(rows.filter((r) => r.codes.length).length, 23);
    assert.deepEqual(rows.find((r) => r.job === "63732").qa, [57, 100, 0]);
    assert.equal(rows.find((r) => r.job === "63734").start, "2026-12-16");
    assert.equal(rows.find((r) => r.job === "63738").day, -2);
    assert.equal(rows.find((r) => r.job === "45648").codes[0], "4471");
    assert.equal(plan(rows).work.length, 16);
  });
