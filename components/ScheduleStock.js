import SkeletonBlock, { SkeletonRows } from "./SkeletonBlock";
import React, { useState, useEffect } from "react";
import { Modal, View, Pressable, ScrollView, StyleSheet } from "react-native";
import { Text, Icon, useTheme, IconButton } from "react-native-paper";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { finishingRequest } from "../services/finishing";
import AppButton from "./ui/AppButton";

const statuses = [
  "Order needed",
  "Out of stock",
  "Low stock",
  "On order",
  "Check match",
  "In stock",
];
const signature = (r) => JSON.stringify([r.id, r.job, r.start]);
export default function ScheduleStock({
  active,
  mobile,
  userName,
  refreshKey,
  onOrder,
  onSchedule,
  canAlert,
}) {
  const { colors: c, dark } = useTheme();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(null);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState({});
  const date = data?.date;
  const storageKey = "@schedule_stock:" + userName;
  useEffect(() => {
    if (!active) {
      setOpen(false);
      setFailed(false);
      setData(null);
      return;
    }
    let stopped = false,
      pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const result = await finishingRequest("/stock");
        if (!Array.isArray(result.rows)) throw Error();
        if (!stopped) {
          setData(result);
          setFailed(false);
        }
      } catch {
        if (!stopped) {
          setFailed(true);
        }
      } finally {
        pending = false;
      }
    }
    load();
    const timer = setInterval(load, 5 * 60 * 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, refreshKey, retry, userName]);
  useEffect(() => {
    let stopped = false;
    setDismissed(null);
    if (date)
      AsyncStorage.getItem(storageKey)
        .then((raw) => {
          const cached = JSON.parse(raw || "null");
          if (!stopped) setDismissed(cached?.date === date ? cached.ids : []);
        })
        .catch(() => {
          if (!stopped) setDismissed([]);
        });
    return () => {
      stopped = true;
    };
  }, [date, storageKey]);
  if (!active) return null;
  const rows = data?.rows || [];
  const issues = rows.filter((r) => r.rank < 5);
  const urgent = rows.filter((r) => r.rank === 0);
  const popup = !!(
    canAlert &&
    !open &&
    !failed &&
    data &&
    !data.stale &&
    dismissed &&
    urgent.some((r) => !dismissed.includes(signature(r)))
  );
  const red = dark ? "#ff998e" : "#a4241b",
    amber = dark ? "#efc468" : "#834c00",
    blue = dark ? "#9ac6ff" : "#245897";
  const green = dark ? "#77d7ba" : "#126143";
  const tone = (r) =>
    r.sample === "Ready"
      ? green
      : r.late || r.atRisk || r.rank === 0
        ? red
        : r.rank <= 2
          ? amber
          : r.rank === 3
            ? blue
            : c.onSurfaceVariant;
  const edge = { borderColor: c.outlineVariant, backgroundColor: c.surface };
  function retryLoad() {
    setFailed(false);
    setRetry((v) => v + 1);
  }
  function dismiss() {
    const ids = [...new Set([...(dismissed || []), ...urgent.map(signature)])];
    setDismissed(ids);
    AsyncStorage.setItem(storageKey, JSON.stringify({ date, ids })).catch(
      () => {},
    );
  }
  function order(r) {
    if (popup) dismiss();
    setOpen(false);
    onOrder(r.name);
  }
  const context = (r) => (r.work ? "" : "Job #") + r.job + "  ·  Day " + r.day;
  const prettyDate = (iso) =>
    new Date(iso + "T12:00:00").toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  const loading = !data && !failed;
  const status = data
    ? "Master Date: " + prettyDate(date) + (failed ? " · Refresh failed" : "")
    : failed
      ? "Stock check unavailable"
      : "Checking schedule…";
  const entry = (r, full) => (
    <Pressable
      key={r.id}
      accessibilityRole="button"
      onPress={() => {
        if (!full) {
          setOpen(true);
          return;
        }
        if (!r.sample && r.rank < 3) {
          order(r);
          return;
        }
        setOpen(false);
        onSchedule();
      }}
      style={({ pressed }) => [
        s.row,
        { borderColor: c.outlineVariant, opacity: pressed ? 0.65 : 1 },
      ]}
    >
      <View style={s.flex}>
        <Text style={s.name}>{r.name}</Text>
        <Text style={[s.small, { color: c.onSurfaceVariant }]}>
          {full && r.jobs
            ? r.jobs.length + " open job" + (r.jobs.length === 1 ? "" : "s")
            : context(r)}
        </Text>
        {full && !!r.lead && !r.due && (
          <Text style={[s.small, { color: c.onSurfaceVariant }]}>
            {r.days ? "Needed in ~" + r.days + "d" : "Needed now"}
          </Text>
        )}
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <Text style={[s.label, { color: tone(r) }]}>
          {r.sample ||
            (r.late
              ? "On order · Late"
              : r.atRisk
                ? "Due after finishing"
                : statuses[r.rank])}
        </Text>
        <Text style={[s.small, { color: c.onSurfaceVariant }]}>
          {r.sample
            ? "Custom stain"
            : r.qty === null
              ? "Verify item"
              : r.qty +
                " gal" +
                (r.incoming
                  ? " · +" + r.incoming + " due"
                  : r.rank < 2
                    ? " · No PO"
                    : r.rank === 2
                      ? " · Min " + r.min
                      : "")}
        </Text>
        {full && !r.sample && r.rank < 3 && (
          <Text style={[s.label, { color: c.primary }]}>Review order</Text>
        )}
      </View>
      <Icon source="chevron-right" size={16} color={c.onSurfaceVariant} />
    </Pressable>
  );
  const detail = (r) => {
    const jobs = r.jobs || [];
    const more = jobs.length - 4;
    return (
      <View key={r.id} style={{ marginBottom: 14 }}>
        <View
          style={{
            backgroundColor:
              r.late || r.atRisk
                ? dark
                  ? "#402630"
                  : "#ffefef"
                : c.surfaceVariant,
            borderRadius: 10,
            overflow: "hidden",
          }}
        >
          {entry(r, true)}
        </View>
        {jobs.slice(0, expanded[r.id] ? jobs.length : 4).map((job, i) => (
          <View
            key={i}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 12,
              gap: 9,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderColor: c.outlineVariant,
            }}
          >
            <View style={[s.heading, { flexWrap: "wrap" }]}>
              <Text style={s.label}>
                {job.work ? "" : "Job #"}
                {job.job}
              </Text>
              {!!job.sample && !job.work && (
                <Text
                  style={[
                    s.label,
                    { color: job.sample === "Ready" ? green : amber },
                  ]}
                >
                  {job.sample}
                </Text>
              )}
              <Text style={[s.small, { color: c.onSurfaceVariant }]}>
                Day {job.day}
              </Text>
            </View>
            {!!job.due && (
              <Text
                style={[
                  s.label,
                  { color: job.late || job.atRisk ? red : blue },
                ]}
              >
                Due {prettyDate(job.due)}
                {job.late
                  ? " · " +
                    job.late +
                    " day" +
                    (job.late === 1 ? "" : "s") +
                    " overdue"
                  : job.atRisk
                    ? " · After expected finishing"
                    : ""}
              </Text>
            )}
            <View style={{ flexDirection: "row", gap: 12 }}>
              {job.qa.map((v, k) => {
                const color =
                  v === null
                    ? c.onSurfaceVariant
                    : v === 100
                      ? green
                      : v === 0
                        ? amber
                        : blue;
                return (
                  <View key={k} style={s.flex}>
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        columnGap: 3,
                      }}
                    >
                      <Text style={[s.small, { color: c.onSurfaceVariant }]}>
                        {["Doors", "Molding", "Cabinets"][k]}
                      </Text>
                      <Text style={[s.small, { fontWeight: "700", color }]}>
                        {v === null ? "N/A" : v + "%"}
                      </Text>
                    </View>
                    {v !== null && (
                      <View
                        style={{
                          height: 4,
                          backgroundColor: c.outlineVariant,
                          borderRadius: 2,
                        }}
                      >
                        <View
                          style={{
                            height: 4,
                            borderRadius: 2,
                            backgroundColor: color,
                            width: v + "%",
                          }}
                        />
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        ))}
        {more > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              setExpanded((old) => ({ ...old, [r.id]: !old[r.id] }))
            }
            style={{ padding: 12, alignItems: "center" }}
          >
            <Text style={[s.label, { color: c.primary }]}>
              {expanded[r.id]
                ? "Show fewer jobs"
                : "Show " + more + " more job" + (more === 1 ? "" : "s")}
            </Text>
          </Pressable>
        )}
      </View>
    );
  };
  const first = urgent[0];
  return (
    <>
      {mobile ? (
        <View style={{ gap: 9 }}>
          <View style={s.heading}>
            <Text style={s.title}>Stock by schedule</Text>
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              testID="usage_schedule_stock!"
              onPress={() => (failed ? retryLoad() : setOpen(true))}
            >
              <Text style={[s.label, { color: amber }]}>
                {failed ? "Retry" : "View all  ›"}
              </Text>
            </Pressable>
          </View>
          {loading ? (
            <>
              <SkeletonBlock width={155} height={16} />
              <SkeletonRows kind="stock" label="Loading scheduled stock" />
            </>
          ) : (
            <Text
              style={{
                color: failed ? amber : c.onSurfaceVariant,
                fontSize: 13,
              }}
            >
              {status}
            </Text>
          )}
          {first && (
            <Pressable
              accessibilityRole="button"
              testID="usage_stock_urgent!"
              onPress={() => setOpen(true)}
              style={[
                s.warning,
                {
                  borderColor: red,
                  backgroundColor: dark ? "#30202a" : "#fff2ef",
                },
              ]}
            >
              <View style={s.heading}>
                <Icon source="alert-outline" size={21} color={red} />
                <Text style={[s.name, { color: red }]}>
                  {urgent.length > 1
                    ? urgent.length + " urgent shortages"
                    : "Order needed"}
                </Text>
                <Text style={[s.label, { color: red }]}>
                  {first.lead}d lead
                </Text>
              </View>
              <Text style={s.title}>{first.name}</Text>
              <Text>{context(first)} · 0 gal · No pending PO</Text>
            </Pressable>
          )}
          {issues.length > (first ? 1 : 0) && (
            <View style={[s.list, edge]}>
              {issues.slice(first ? 1 : 0, 3).map((r) => entry(r, false))}
            </View>
          )}
          {data && !issues.length && (
            <Text>
              {rows.length
                ? "No scheduled shortages found."
                : "No open finishes listed."}
            </Text>
          )}
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          testID="usage_schedule_stock!"
          onPress={() => (failed ? retryLoad() : setOpen(true))}
          style={[s.desktop, edge]}
        >
          <Icon
            source={first ? "alert-outline" : "calendar-check-outline"}
            size={21}
            color={first ? red : c.primary}
          />
          <Text style={s.label}>Stock by schedule</Text>
          {loading ? (
            <SkeletonBlock width={68} height={14} />
          ) : (
            <Text style={[s.label, { color: first ? red : amber }]}>
              {failed
                ? "Retry"
                : !data
                  ? "…"
                  : first
                    ? urgent.length + " urgent"
                    : issues.length + " to check"}
            </Text>
          )}
        </Pressable>
      )}
      <Modal
        transparent
        visible={open || popup}
        animationType="fade"
        onRequestClose={() => (popup ? dismiss() : setOpen(false))}
      >
        <View style={s.scrim}>
          <View
            style={[
              s.dialog,
              { backgroundColor: c.surfaceContainerHigh || c.surface },
            ]}
          >
            <View style={s.heading}>
              {popup && <Icon source="alert-outline" color={red} size={24} />}
              <Text
                style={[s.title, { flex: 1, color: popup ? red : c.onSurface }]}
              >
                {popup ? "Urgent stock alert" : "Stock by schedule"}
              </Text>
              <IconButton
                icon="close"
                accessibilityLabel="Close"
                onPress={() => (popup ? dismiss() : setOpen(false))}
                style={{ margin: 0 }}
              />
            </View>
            {loading ? (
              <SkeletonBlock width={155} height={16} />
            ) : (
              <Text style={{ color: c.onSurfaceVariant }}>{status}</Text>
            )}
            {popup ? (
              <Text>
                No stock or pending PO for these scheduled colors. Review before
                ordering.
              </Text>
            ) : null}
            <ScrollView
              style={{ flexShrink: 1 }}
              contentContainerStyle={{ paddingBottom: 4 }}
            >
              {loading ? (
                <SkeletonRows kind="finishing" />
              ) : popup ? (
                urgent.map((r) => entry(r, true))
              ) : (
                rows.map(detail)
              )}
            </ScrollView>
            {popup ? (
              <AppButton onPress={dismiss}>Dismiss for today</AppButton>
            ) : (
              <AppButton
                mode="outlined"
                onPress={() => {
                  setOpen(false);
                  onSchedule();
                }}
              >
                Open finishing schedule
              </AppButton>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}
const s = StyleSheet.create({
  flex: { flex: 1, gap: 4 },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: { fontWeight: "700", fontSize: 20 },
  name: { fontWeight: "700", fontSize: 15, flexShrink: 1 },
  label: { fontSize: 13, fontWeight: "700" },
  small: { fontSize: 12, lineHeight: 17 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  list: { borderRadius: 10, borderWidth: 1, overflow: "hidden" },
  warning: { borderRadius: 12, borderWidth: 1, padding: 14, gap: 7 },
  desktop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
    flexGrow: 1,
  },
  scrim: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.62)",
    padding: 15,
  },
  dialog: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "86%",
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
});
