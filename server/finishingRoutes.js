"use strict";
const cron = require("node-cron");
const { getSession } = require("./stainFormulasStore");
const {
  parseMaster,
  linkedOrders,
  sampleEligible,
} = require("./finishingSchedule");

// Daily 6:30 AM Pacific pull uses this URL; override with FINISHING_MASTER_URL if needed.
const source = process.env.FINISHING_MASTER_URL || "http://pctm1.com/sch.pdf";
const pacificDate = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "America/Los_Angeles" });
async function download() {
  const res = await fetch(source, {
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  if (!res.ok) throw Error("Master unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw Error("Master too large");
    chunks.push(chunk);
  }
  return parseMaster(Buffer.concat(chunks));
}

function registerFinishing(
  app,
  { pool },
  readMaster = download,
  { scheduleDailyCron = true } = {},
) {
  let refresh,
    initialized,
    checked = 0,
    failed = false,
    dateRetryTimer;
  async function update({ force = false, scheduleDateRetry = false } = {}) {
    if (!initialized) {
      await pool.query(`CREATE TABLE IF NOT EXISTS finishing_master (
        report_date text PRIMARY KEY, jobs jsonb NOT NULL);
        CREATE TABLE IF NOT EXISTS finishing_samples (
        sample_key text PRIMARY KEY, completed_by text NOT NULL, completed_at timestamptz NOT NULL DEFAULT now());
        ALTER TABLE finishing_samples ENABLE ROW LEVEL SECURITY;
        ALTER TABLE finishing_master ENABLE ROW LEVEL SECURITY`);
      initialized = true;
    }
    try {
      const master = await readMaster();
      const today = pacificDate();
      const {
        rows: [latest],
      } = await pool.query(
        "SELECT report_date FROM finishing_master ORDER BY report_date DESC LIMIT 1",
      );
      const shouldPersist = force
        ? !latest ||
          master.date === today ||
          master.date > latest.report_date
        : master.date === today;
      if (!shouldPersist) {
        failed = !force;
        if (!force) {
          console.warn(
            `Finishing master refresh skipped: PDF report date ${master.date} is not today (${today}); keeping existing schedule data`,
          );
          if (scheduleDateRetry) queueDateRetry();
        }
        checked = Date.now();
        return;
      }
      await pool.query(
        `INSERT INTO finishing_master VALUES ($1,$2)
        ON CONFLICT(report_date) DO UPDATE SET jobs=excluded.jobs`,
        [master.date, JSON.stringify(master.rows)],
      );
      failed = false;
    } catch (e) {
      failed = true;
      console.warn("Finishing master refresh failed", e.message);
    }
    checked = Date.now();
  }
  function queueDateRetry() {
    if (dateRetryTimer) return;
    dateRetryTimer = setTimeout(() => {
      dateRetryTimer = null;
      if (!refresh)
        refresh = update({ scheduleDateRetry: true }).finally(() => {
          refresh = null;
        });
    }, 12 * 60 * 1000);
  }
  if (scheduleDailyCron) {
    cron.schedule(
      "30 6 * * *",
      () => {
        if (!refresh)
          refresh = update({ scheduleDateRetry: true }).finally(() => {
            refresh = null;
          });
      },
      { timezone: "America/Los_Angeles" },
    );
  }
  async function schedule({ force = false } = {}) {
    if (
      force ||
      Date.now() - checked > (failed ? 60000 : 15 * 60000)
    ) {
      if (!refresh)
        refresh = update({ force }).finally(() => {
          refresh = null;
        });
      await refresh;
    }
    const {
      rows: [latest],
    } = await pool.query(
      "SELECT * FROM finishing_master ORDER BY report_date DESC LIMIT 1",
    );
    if (!latest) throw Error("No verified report");
    return {
      rows: latest.jobs,
      date: latest.report_date,
      stale: failed || latest.report_date !== pacificDate(),
    };
  }

  app.use("/api/finishing", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const session = await getSession(
        pool,
        (req.get("authorization") || "").replace(/^Bearer\s+/i, ""),
      );
      if (!session)
        return res
          .status(401)
          .json({ error: "Sign in again to open finishing." });
      if (!["user", "admin"].includes(session.role)) return res.sendStatus(403);
      req.finisher = session;
      next();
    } catch {
      res.status(503).json({ error: "Could not verify sign-in." });
    }
  });
  app.post("/api/finishing/refresh", async (req, res) => {
    try {
      const data = await schedule({ force: true });
      res.json({ date: data.date, stale: data.stale });
    } catch (e) {
      console.error("Finishing refresh", e.message);
      res.status(503).json({
        error:
          "Could not download the master schedule. Try again shortly.",
      });
    }
  });
  app.get("/api/finishing/stock", async (req, res) => {
    if (req.finisher.role !== "admin") return res.sendStatus(403);
    try {
      const master = await schedule();
      const [stock, orders, samples] = await Promise.all([
        pool.query(`SELECT id,name,color_label,type,quantity,"minQuantity" FROM items
          WHERE type IN ('paint','clear','stain','custom_paint','custom_stain')`),
        pool.query(`SELECT ol.item_id,ol.job_name,ol.quantity,ol.received_quantity,left(o.placed_at,10) AS placed,o.lead_time_days FROM order_lines ol
          JOIN orders o ON o.id=ol.order_id WHERE o.status='open' AND ol.quantity>ol.received_quantity`),
        pool.query("SELECT sample_key FROM finishing_samples"),
      ]);
      const completed = new Set(samples.rows.map((s) => s.sample_key));
      res.json(
        require("./scheduleRisk").scheduleRisk(
          master,
          stock.rows,
          orders.rows,
          {
            today: pacificDate(),
            done: (row, code) => completed.has(sampleKey(row, code)),
          },
        ),
      );
    } catch (e) {
      console.error("Schedule stock check", e.message);
      res
        .status(503)
        .json({ error: "Could not verify schedule, inventory and open POs." });
    }
  });
  app.get("/api/finishing", async (req, res) => {
    try {
      const data = await schedule();
      const completed = await pool.query("SELECT * FROM finishing_samples");
      const done = new Map(completed.rows.map((r) => [r.sample_key, r]));
      const stains = [],
        paints = [];
      const alerts = req.query.alerts === "1";
      let orders = [],
        formulas = [];
      if (!alerts) {
        ({ orders, formulas } = await references(pool));
      }
      // The report eventually drops finished jobs. Keep their completion record
      // available even once the source row is gone.
      const currentKeys = new Set();
      for (const row of data.rows)
        for (const code of row.codes) {
          if (code.startsWith("1")) {
            const key = sampleKey(row, code);
            currentKeys.add(key);
            stains.push({
              ...row,
              key,
              code,
              done: done.get(key)?.completed_at,
              formulas: formulas.filter(
                (f) => String(f.formula_number).replace(/\D/g, "") === code,
              ),
            });
          } else if (!alerts) {
            paints.push({
              ...row,
              code,
              orders: linkedOrders(row, code, orders),
            });
          }
        }
      const due = stains.filter(
        (s) => sampleEligible(s) && s.day === 0 && !s.done,
      );
      if (alerts && req.finisher.role !== "admin") return res.sendStatus(403);
      if (alerts)
        return res.json({
          date: data.date,
          codes: data.stale ? [] : due.map((s) => s.code),
        });
      for (const [key, entry] of done) {
        if (currentKeys.has(key)) continue;
        const [job, part, start, code, material] = JSON.parse(key);
        stains.push({
          key,
          job,
          part,
          start,
          code,
          material,
          finish: "Custom " + code,
          archived: true,
          done: entry.completed_at,
          formulas: formulas.filter(
            (f) => String(f.formula_number).replace(/\D/g, "") === code,
          ),
        });
      }
      res.json({ ...data, stains, paints });
    } catch (e) {
      console.error("Finishing query", e.message);
      res.status(503).json({
        error:
          "Could not verify the master schedule and inventory records. Try again shortly.",
      });
    }
  });
  app.put("/api/finishing/sample", async (req, res) => {
    try {
      const { key, done } = req.body || {};
      const data = await schedule();
      if (
        typeof done !== "boolean" ||
        !data.rows.some(
          (row) =>
            sampleEligible(row) &&
            row.codes.some(
              (code) => code.startsWith("1") && sampleKey(row, code) === key,
            ),
        )
      )
        return res
          .status(409)
          .json({ error: "Schedule changed. Refresh the list." });
      if (done)
        await pool.query(
          "INSERT INTO finishing_samples(sample_key,completed_by) VALUES ($1,$2) ON CONFLICT DO NOTHING",
          [key, req.finisher.userName],
        );
      else
        await pool.query("DELETE FROM finishing_samples WHERE sample_key=$1", [
          key,
        ]);
      res.json({ done });
    } catch {
      res.status(503).json({ error: "Sample status could not be saved." });
    }
  });
}
function sampleKey(row, code) {
  return JSON.stringify([
    row.job,
    row.part,
    row.start,
    code,
    row.material.toLowerCase(),
  ]);
}
async function references(pool) {
  const [lines, recipes] = await Promise.all([
    pool.query(`SELECT o.po_number,ol.job_name,ol.quantity,ol.received_quantity,
            concat_ws(' ',i.name,i.color_label,i.external_code) AS item_name
            FROM orders o JOIN order_lines ol ON o.id=ol.order_id JOIN items i ON i.id=ol.item_id
            WHERE o.status IN ('open','received','completed') AND trim(ol.job_name)<>'' AND ol.quantity>0
            ORDER BY o.placed_at DESC`),
    pool.query(`SELECT id,formula_number,color_name,wood_species,material_form
            FROM stain_formulas WHERE NOT coalesce(is_demo,false)`),
  ]);
  return { orders: lines.rows, formulas: recipes.rows };
}
module.exports = { registerFinishing, sampleKey, references };
