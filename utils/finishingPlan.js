// Keep the master day as printed, including holiday and split release groups.
function plan(rows) {
  const queues = {
    today: [],
    carry: [],
    early: [],
    work: [],
    samples: [],
    upcoming: [],
    closed: [],
  };
  for (const row of rows) {
    const open = row.qa.some((q) => q !== null && q < 100);
    const moving = row.qa.some((q) => q > 0);
    let section;
    if (row.job === "999") section = "samples";
    else if (!open) section = "closed";
    else if (row.day < 0) section = "upcoming";
    else if (row.work) section = "work";
    else if (row.day === 4) section = "today";
    else if (row.day > 4) section = "carry";
    else if (moving) section = "early";
    else section = "upcoming";
    queues[section].push(row);
  }
  return queues;
}
function paintStatus(orders) {
  if (!orders.length) return "No linked PO";
  return orders.every((o) => o.quantity > 0 && o.received >= o.quantity)
    ? "Received"
    : "Ordered · pending";
}
module.exports = { plan, paintStatus };
