import { SkeletonRows } from "../components/SkeletonBlock";
import React, { useEffect, useState, useRef } from "react";
import { View, StyleSheet, Pressable, TextInput, Linking } from "react-native";
import { Text, useTheme } from "react-native-paper";
import AppButton from "../components/ui/AppButton";
import { finishingRequest } from "../services/finishing";
import { plan, paintStatus } from "../utils/finishingPlan";

function stamp(iso) {
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
const bands = [
  "#ccc",
  "#fff99a",
  "#afffaf",
  "#bacfe6",
  "#ffcccc",
  "#efccff",
  "#ddd",
];
const finishKey = (value) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^(?:custom\s*|#)(?=\d{4}$)/, "");
const labels = ["Doors", "Molding", "Cabinets"];

function Job({ row, mode, onSample, onFormula, busy }) {
  const { colors, dark } = useTheme();
  const {
    job,
    part,
    work,
    parent,
    day,
    start,
    material,
    finish,
    qa,
    lf,
    code,
    orders,
    formulas,
  } = row;
  const sample = mode === "Stains" && !work && job !== "999" && day >= 0;
  const pending = orders && paintStatus(orders) !== "Received";
  const green = dark ? "#8fe2ae" : "#216142";
  const amber = dark ? "#ffcf78" : "#8b5107";
  return (
    <View style={[s.job, { borderColor: colors.outlineVariant }]}>
      <View
        style={[
          s.band,
          { backgroundColor: bands[new Date(start + "T12:00:00").getDay()] },
        ]}
      />
      <View style={{ flex: 1, gap: 5 }}>
        <View style={s.line}>
          <Text style={s.name}>
            {code ? "Custom " + code : finish || "Finish not listed"}
          </Text>
          {orders && (
            <Text style={{ color: pending ? amber : green, fontWeight: "700" }}>
              {paintStatus(orders)}
            </Text>
          )}
          {sample && (
            <AppButton
              compact
              mode={row.done ? "outlined" : "contained"}
              disabled={busy}
              onPress={() => onSample(row)}
            >
              {row.done ? "Reopen" : "Mark done"}
            </AppButton>
          )}
        </View>
        <Text style={{ fontWeight: "600" }}>
          {work ? "WO #" : job === "999" ? "Sample #" : "Job #"}
          {job}
          {part ? " · " + part : ""}
          {parent ? "  /  Job " + parent : ""}
          {!row.archived && lf != null && " · " + lf + " LF"}
        </Text>
        <Text style={{ color: colors.onSurfaceVariant }}>
          {material || "Material not listed"}
          {code && finish !== "Custom " + code ? "  ·  " + finish : ""}
        </Text>
        <Text style={s.meta}>
          {row.archived
            ? "Archived · " + start
            : "Day " + day + " · " + stamp(start) + " · Order " + row.order}
          {row.done ? " · Done " + new Date(row.done).toLocaleDateString() : ""}
          {work && day > 2 && qa.some((v) => v !== null && v < 100)
            ? "   ·   Past 2 days"
            : ""}
        </Text>
        {orders?.map((o, i) => (
          <Text key={i} style={s.meta}>
            PO {o.po} · {o.received} of {o.quantity} received
          </Text>
        ))}
        {formulas?.length === 0 && (
          <Text style={{ color: amber }}>No matching formula</Text>
        )}
        {formulas?.map((f) => (
          <Pressable
            key={f.id}
            accessibilityRole="button"
            onPress={() => onFormula(f.id)}
            style={{ paddingVertical: 6 }}
          >
            <Text
              style={{ fontWeight: "600", textDecorationLine: "underline" }}
            >
              {[
                "Formula " + f.formula_number,
                f.color_name,
                f.wood_species,
                f.material_form === "unknown" ? null : f.material_form,
              ]
                .filter(Boolean)
                .join(" · ")}{" "}
              ›
            </Text>
          </Pressable>
        ))}
        {!code && (
          <View style={s.line}>
            {qa.map((q, i) => (
              <View key={i} style={{ minWidth: 76, flex: 1, gap: 4 }}>
                <Text
                  style={[
                    s.meta,
                    { color: q === 100 ? green : colors.onSurfaceVariant },
                  ]}
                >
                  {labels[i]} {q === null ? "—" : q + "%"}
                </Text>
                <View
                  style={{
                    height: 4,
                    backgroundColor: colors.outlineVariant,
                    borderRadius: 2,
                  }}
                >
                  <View
                    style={{
                      height: 4,
                      width: (q || 0) + "%",
                      borderRadius: 2,
                      backgroundColor: q === 100 ? green : "#C9972E",
                    }}
                  />
                </View>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

export default function FinishingScreen({ samples, refreshKey, onFormula }) {
  const { colors } = useTheme();
  const [tab, setTab] = useState(samples ? "Stains" : "Today");
  const [scope, setScope] = useState("Due");
  const [query, setQuery] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  async function load(row, { forceRefresh = false } = {}) {
    const id = ++seq.current;
    setBusy(true);
    setError("");
    try {
      if (row)
        await finishingRequest("/sample", { key: row.key, done: !row.done });
      else if (forceRefresh)
        await finishingRequest("/refresh", undefined, { method: "POST" });
      const next = await finishingRequest();
      if (id === seq.current) setData(next);
    } catch (e) {
      if (id === seq.current) setError(e.message);
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    load(undefined, { forceRefresh: true });
    const timer = setInterval(() => load(), 15 * 60 * 1000);
    return () => {
      clearInterval(timer);
      seq.current++;
    };
  }, [refreshKey]);
  const matches = (r) =>
    [
      r.job,
      r.job + "-" + r.part,
      r.part,
      r.parent,
      r.material,
      r.finish,
      r.code,
      ...(r.formulas || []).map((f) => f.color_name),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const rows = (data?.rows || []).filter(matches);
  const q = plan(rows);
  const stains = (data?.stains || []).filter(matches);
  const paints = (data?.paints || []).filter(matches);
  const regular = stains.filter((r) => !r.work && r.job !== "999");
  const due = regular
    .filter((r) => !r.done && r.day >= 0)
    .sort((a, b) => a.day - b.day);
  const groups = {
    Today: [
      ["Day 4", q.today],
      ["Carryover", q.carry],
      ["Already started", q.early],
      ["Work orders · two-day turnaround", q.work],
    ],
    Paints: [
      [
        "Check material",
        paints.filter((r) => paintStatus(r.orders) !== "Received"),
      ],
      ["Received", paints.filter((r) => paintStatus(r.orders) === "Received")],
    ],
    Stains: [
      [
        {
          Due: "Make samples",
          Future: "Before Day 0",
          Completed: "Samples made",
          Other: "Work orders & client samples",
        }[scope],
        {
          Due: due,
          Completed: regular.filter((r) => r.done),
          Future: regular.filter((r) => r.day < 0 && !r.done),
          Other: stains.filter((r) => r.work || r.job === "999"),
        }[scope],
      ],
    ],
    Master: [["Full schedule", rows]],
  }[tab];
  const tabs = (names, current, select) => (
    <View style={s.line}>
      {names.map((name) => (
        <AppButton
          key={name}
          mode={current === name ? "contained" : "outlined"}
          compact
          onPress={() => select(name)}
        >
          {name}
          {name === "Due" ? " (" + due.length + ")" : ""}
        </AppButton>
      ))}
    </View>
  );
  const display = groups.flatMap((g) => g[1]);
  const finishes = new Set();
  for (const row of display) {
    for (const part of row.finish.split(",")) {
      const name = part.trim();
      if (!name || /^(none|unfinished)$/i.test(name)) continue;
      const key = finishKey(name);
      finishes.add(key);
    }
  }
  return (
    <View style={s.page}>
      <View style={s.line}>
        <View style={{ flexGrow: 1 }}>
          <Text variant="headlineSmall" style={{ fontWeight: "700" }}>
            {samples ? "Stain samples" : "Finishing schedule"}
          </Text>
          <Text>
            {data
              ? stamp(data.date) + "  ·  " + data.date.slice(0, 4)
              : "Master schedule"}
          </Text>
        </View>
        <AppButton
          compact
          onPress={() => Linking.openURL("http://pctm1.com/sch.pdf")}
        >
          PDF ↗
        </AppButton>
        <AppButton
          compact
          mode="outlined"
          disabled={busy}
          onPress={() => load()}
        >
          Refresh
        </AppButton>
      </View>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: colors.error }}>
          {error} {data ? "Showing the previous result." : ""}
        </Text>
      )}
      {data?.stale && (
        <Text style={{ color: colors.error }}>
          Latest available master dated {data.date}. Today’s schedule is
          unverified.
        </Text>
      )}
      {samples
        ? tabs(["Due", "Future", "Completed", "Other"], scope, setScope)
        : tabs(["Today", "Paints", "Master"], tab, (next) => {
            setTab(next);
            setQuery("");
          })}
      <TextInput
        placeholder="Search color, job or material"
        placeholderTextColor={colors.onSurfaceVariant}
        accessibilityLabel="Search color, job or material"
        value={query}
        onChangeText={setQuery}
        clearButtonMode="while-editing"
        style={[
          s.search,
          {
            backgroundColor: colors.surface,
            borderColor: colors.outlineVariant,
            color: colors.onSurface,
          },
        ]}
      />
      {!data && !error && (
        <SkeletonRows
          kind={samples ? "card" : "finishing"}
          label="Loading finishing schedule"
        />
      )}
      {data && (
        <>
          {tab === "Today" && (
            <>
              <Text style={s.name}>
                {finishes.size} finishes · {display.length} rows ·{" "}
                {display.reduce((n, r) => n + r.lf, 0).toLocaleString()} Final
                LF
              </Text>
              <Text style={{ color: colors.onSurfaceVariant }}>
                Estimated workload · LF includes each job’s full footage.
              </Text>
            </>
          )}
          {tab === "Stains" && (
            <Text>
              Make a sample on the listed wood at Day 0. Check the formula
              before mixing. Work orders and client samples are reference only.
            </Text>
          )}
          {tab === "Paints" && (
            <Text>
              Matches require the job and color on the same PO line. Partial
              receipts stay pending.
            </Text>
          )}
          {tab === "Master" && (
            <Text>
              Grouped by manufacturing start. The stripe indicates the release
              weekday. A dash means QA does not apply.
            </Text>
          )}
          {!display.length && (
            <Text style={s.section}>
              {query ? "No matches" : "Nothing in this queue"}
            </Text>
          )}
          {groups.map(
            ([title, list]) =>
              list.length > 0 && (
                <View key={title} style={{ gap: 8 }}>
                  <Text style={s.section}>
                    {title} · {list.length}
                  </Text>
                  <View
                    style={{
                      borderRadius: 12,
                      overflow: "hidden",
                      backgroundColor: colors.surface,
                    }}
                  >
                    {list.map((row, i) => (
                      <React.Fragment
                        key={[row.start, row.job, row.part, row.code, i].join(
                          "/",
                        )}
                      >
                        {tab === "Master" &&
                          list[i - 1]?.start !== row.start && (
                            <Text
                              style={[
                                s.group,
                                { backgroundColor: colors.surfaceVariant },
                              ]}
                            >
                              {stamp(row.start)} · Day {row.day}
                            </Text>
                          )}
                        <Job
                          row={row}
                          mode={tab}
                          busy={busy}
                          onSample={load}
                          onFormula={onFormula}
                        />
                      </React.Fragment>
                    ))}
                  </View>
                </View>
              ),
          )}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: {
    width: "100%",
    maxWidth: 1000,
    alignSelf: "center",
    gap: 14,
    padding: 14,
    paddingBottom: 64,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  name: { fontWeight: "700", fontSize: 17, flexGrow: 1, flexShrink: 1 },
  section: { fontWeight: "700", fontSize: 18, marginTop: 8 },
  group: { fontWeight: "700", padding: 12 },
  job: { flexDirection: "row", borderBottomWidth: 1, padding: 14, gap: 12 },
  band: { width: 6, borderRadius: 3 },
  meta: { fontSize: 12, lineHeight: 18 },
  search: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    minHeight: 44,
    fontSize: 16,
  },
});
