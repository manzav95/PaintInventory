import React from "react";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import Shimmer from "./SkeletonShimmer";

export default function SkeletonBlock({
  height = 16,
  width = "100%",
  borderRadius = 6,
  style,
}) {
  const { dark } = useTheme();
  return (
    <View
      pointerEvents="none"
      style={[
        {
          height,
          width,
          borderRadius,
          overflow: "hidden",
          backgroundColor: dark ? "#293449" : "#dfe5ec",
        },
        style,
      ]}
    >
      <Shimmer dark={dark} />
    </View>
  );
}

export function SkeletonStack({ lines = 3, gap = 10, style }) {
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={[{ width: "100%", gap }, style]}
    >
      {Array.from({ length: lines }, (_, i) => (
        <SkeletonBlock
          key={i}
          height={i === 0 ? 18 : 14}
          width={i === lines - 1 ? "62%" : "100%"}
        />
      ))}
    </View>
  );
}

// Match the geometry of the pending content without rendering interactive controls.
export function SkeletonRows({
  kind = "list",
  count = 3,
  style,
  label = "Loading",
}) {
  const { colors } = useTheme();
  const stock = kind === "stock",
    card = kind === "finishing" || kind === "card";
  const edge = {
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surface,
  };
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={[
        { width: "100%", gap: card ? 12 : 0 },
        stock && [styles.panel, edge],
        style,
      ]}
    >
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={[
            {
              paddingHorizontal: stock || card ? 12 : 4,
              paddingVertical: stock ? 10 : 14,
              gap: 18,
              borderColor: colors.outlineVariant,
              borderBottomWidth: i < count - 1 ? StyleSheet.hairlineWidth : 0,
            },
            card && [styles.panel, edge],
          ]}
        >
          <View style={styles.row}>
            {(kind === "inventory" || kind === "history") && (
              <SkeletonBlock width={40} height={40} borderRadius={9} />
            )}
            <View style={{ flex: 1, gap: 9 }}>
              <SkeletonBlock
                height={14}
                width={stock ? "36%" : ["72%", "56%", "64%"][i % 3]}
              />
              <SkeletonBlock height={11} width={stock ? "78%" : "47%"} />
            </View>
            <View
              style={{
                width: stock ? "32%" : "21%",
                alignItems: "flex-end",
                gap: 9,
              }}
            >
              <SkeletonBlock height={13} />
              {stock && <SkeletonBlock height={11} width="72%" />}
            </View>
          </View>
          {kind === "finishing" && (
            <View style={styles.row}>
              {["Doors", "Molding", "Cabinets"].map((name) => (
                <View key={name} style={{ flex: 1, gap: 7 }}>
                  <Text
                    style={{ fontSize: 12, color: colors.onSurfaceVariant }}
                  >
                    {name}
                  </Text>
                  <SkeletonBlock height={6} />
                </View>
              ))}
            </View>
          )}
          {kind === "card" && <SkeletonBlock height={24} />}
        </View>
      ))}
    </View>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  panel: { borderRadius: 10, borderWidth: 1, overflow: "hidden" },
});
