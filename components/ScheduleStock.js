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
  const date = data?.date;
  const storageKey = "@schedule_stock:" + userName;
  useEffect(() => {
    if (!active) {
      setOpen(false);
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
          setData(null);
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
    data &&
    !data.stale &&
    dismissed &&
    urgent.some((r) => !dismissed.includes(signature(r)))
  );
  const red = dark ? "#ff998e" : "#a4241b",
    amber = dark ? "#efc468" : "#834c00",
    blue = dark ? "#9ac6ff" : "#245897";
  const tone = (r) =>
    r.rank === 0
      ? red
      : r.rank <= 2
        ? amber
        : r.rank === 3
          ? blue
          : c.onSurfaceVariant;
  const edge = { borderColor: c.outlineVariant, backgroundColor: c.surface };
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
  const context = (r) =>
    (r.work ? "" : "Job #") + r.job + "  ·  Day " + r.day;
  const status = data?.stale
    ? "Last master " + date + " · Verify before ordering"
    : data
      ? "Master " + date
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
        if (r.rank < 3) {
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
          {context(r)}
        </Text>
        {full && r.lead && (
          <Text style={[s.small, { color: c.onSurfaceVariant }]}>
            {r.lead}d lead ·{" "}
            {r.days ? "Needed in ~" + r.days + "d" : "Needed now"}
          </Text>
        )}
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <Text style={[s.label, { color: tone(r) }]}>{statuses[r.rank]}</Text>
        <Text style={[s.small, { color: c.onSurfaceVariant }]}>
          {r.qty === null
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
        {full && r.rank < 3 && (
          <Text style={[s.label, { color: c.primary }]}>Review order</Text>
        )}
      </View>
      <Icon source="chevron-right" size={16} color={c.onSurfaceVariant} />
    </Pressable>
  );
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
              onPress={() => (failed ? setRetry((v) => v + 1) : setOpen(true))}
            >
              <Text style={[s.label, { color: amber }]}>
                {failed ? "Retry" : "View all  ›"}
              </Text>
            </Pressable>
          </View>
          <Text
            style={{
              color: data?.stale || failed ? amber : c.onSurfaceVariant,
              fontSize: 13,
            }}
          >
            {status}
          </Text>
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
              {issues
                .slice(first ? 1 : 0, 3)
                .map((r) => entry(r, false))}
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
          onPress={() => (failed ? setRetry((v) => v + 1) : setOpen(true))}
          style={[s.desktop, edge]}
        >
          <Icon
            source={first ? "alert-outline" : "calendar-check-outline"}
            size={21}
            color={first ? red : c.primary}
          />
          <Text style={s.label}>Stock by schedule</Text>
          <Text style={[s.label, { color: first ? red : amber }]}>
            {failed
              ? "Retry"
              : !data
                ? "…"
                : first
                  ? urgent.length + " urgent"
                  : data.stale
                    ? "Verify date"
                    : issues.length + " to check"}
          </Text>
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
            <Text style={{ color: data?.stale ? amber : c.onSurfaceVariant }}>
              {status}
            </Text>
            {popup ? (
              <Text>
                No stock or pending PO for these scheduled colors. Review before
                ordering.
              </Text>
            ) : (
              <Text style={s.small}>
                7 days for custom paint and all stains · 3 days for standard
                paint and clears. Earliest at-risk job shown per color.
              </Text>
            )}
            <ScrollView style={{ flexShrink: 1 }}>
              {(popup ? urgent : rows).map((r) => entry(r, true))}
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
