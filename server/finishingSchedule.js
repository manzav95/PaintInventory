"use strict";

// Bluebeam master, 14 x 8.5 inches. The Orders baseline identifies a job
// even when its finish, wood species or work order wraps across lines.
async function parseMaster(bytes) {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdf.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    verbosity: 0,
  });
  const rows = [];
  let group, date, total;
  try {
    const doc = await task.promise;
    if (doc.numPages > 80) throw Error("Unexpected schedule length");
    for (let page = 1; page <= doc.numPages; page++) {
      const sheet = await doc.getPage(page);
      const { width, height } = sheet.getViewport({ scale: 1 });
      const cells = (await sheet.getTextContent()).items
        .filter((i) => i.str?.trim())
        .map((i) => ({
          x: (i.transform[4] * 1008) / width,
          y: ((height - i.transform[5]) * 612) / height,
          s: i.str.trim(),
        }))
        .sort((a, b) => a.y - b.y || a.x - b.x);
      const header = cells.find(
        (c) => c.s === "Finish Type" && Math.abs(c.x - 378) < 3,
      );
      if (
        !header ||
        !cells.some((c) => c.s === "Final LF" && Math.abs(c.x - 413) < 3)
      )
        throw Error("Master columns changed");
      if (page === 1) {
        const match = cells
          .find((c) => c.s.includes("Today's Schedule"))
          ?.s.match(/(\d+)\/(\d+)\/(\d{4})/);
        if (!match) throw Error("Missing report date");
        date = [
          match[3],
          match[1].padStart(2, "0"),
          match[2].padStart(2, "0"),
        ].join("-");
      }
      const orderRight = 103;
      for (const { x, y, s } of cells) {
        const m = s.match(
          /^Mfg Start Days\s*:\s*([\d-]+),\s*Day\s*:\s*(-?\d+)/,
        );
        if (m) {
          group = { start: m[1], day: Number(m[2]) };
          continue;
        }
        if (x >= 15 && x < 20 && /^\d+$/.test(s)) total = Number(s);
        if (y < header.y + 9) continue;
        const line = cells.filter((c) => Math.abs(c.y - y) < 7.3);
        const col = (left, right) =>
          line
            .filter((c) => c.x >= left && c.x < right)
            .map((c) => c.s)
            .join(" ");
        const jobText = line
          .filter((c) => c.x >= 25 && c.x < 47)
          .map((c) => c.s)
          .join(" ")
          .replace(/^WO#\s*/, "");
        const orderCell =
          line.find((c) => c.x >= 67 && c.x < 89 && /^\d+$/.test(c.s)) ||
          (/^\d+$/.test(jobText) &&
            line
              .filter((c) => c.x >= 89 && c.x < orderRight && /^\d+$/.test(c.s))
              .sort((a, b) => a.x - b.x)[0]);
        let order;
        if (orderCell) {
          if (x !== orderCell.x || s !== orderCell.s) continue;
          order = s;
        } else if (x >= 25 && x < 47 && /^\d+$/.test(s)) {
          if (
            cells.some(
              (c) =>
                c.s === s &&
                c.x >= 25 &&
                c.x < 47 &&
                c.y < y - 2 &&
                c.y > y - 25,
            )
          )
            continue;
          order = col(67, orderRight).match(/^\d+/)?.[0] || "0";
        } else continue;
        if (!group) throw Error("Missing manufacturing group");
        const qa = (left, right) => {
          const text = col(left, right);
          if (text === "NA") return null;
          if (!/^([0-9]{1,2}|100)%$/.test(text))
            throw Error("Invalid QA on page " + page + " at " + y + " " + text);
          return parseInt(text, 10);
        };
        const raw = col(15, 47),
          work = raw.startsWith("WO#"),
          job = raw.replace(/^WO#\s*/, "");
        if (!/^\d+$/.test(job))
          throw Error("Invalid job on page " + page + " at " + y + " " + raw);
        const ref = col(112, 163);
        const row = {
          ...group,
          page,
          job,
          part: col(47, 67),
          order,
          work,
          parent: work
            ? ref.match(/^\d{4,6}(?:-[A-Za-z0-9]+)?$/)?.[0]
            : undefined,
          material: col(332, 371.5),
          finish: col(371.5, 411),
          lf: col(411, 433) ? Number(col(411, 433).replace(/,/g, "")) : null,
          qa: [qa(663, 691), qa(691, 718), qa(718, 746)],
        };
        row.codes = [
          ...new Set(row.finish.match(/(?<!\d)[134]\d{3}(?!\d)/g) || []),
        ];
        rows.push(row);
      }
    }
    if (
      !rows.length ||
      total !== rows.length ||
      rows.some((r) => Number.isNaN(r.lf))
    )
      throw Error("Incomplete master " + rows.length + "/" + total);
    return { date, rows };
  } finally {
    await task.destroy();
  }
}

function linkedOrders(row, code, lines) {
  const keys = [
    row.job,
    row.job + row.part,
    row.parent,
    row.parent?.split("-")[0],
  ].filter(Boolean);
  return lines
    .filter((l) => {
      const job = l.job_name
        .toUpperCase()
        .replace(/^(?:JOB|WO)\s*/, "")
        .replace(/[^A-Z0-9]/g, "");
      return (
        keys.some((k) => k.replace(/-/g, "").toUpperCase() === job) &&
        (l.item_name.match(/(?<!\d)[34]\d{3}(?!\d)/g) || []).includes(code)
      );
    })
    .map((l) => ({
      po: l.po_number,
      received: l.received_quantity,
      quantity: l.quantity,
    }));
}
function sampleEligible(row) {
  return !row.work && row.job !== "999" && row.day >= 0;
}
module.exports = { parseMaster, linkedOrders, sampleEligible };
