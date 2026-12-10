import React from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { initialWindowMetrics } from "react-native-safe-area-context";
import { colors, fontFamily } from "../theme/tokens";

/** Icon + label row. Safe-area inset sits below this. */
export const MOBILE_TAB_BAR_BODY = 52;

const TABS = [
  {
    key: "home",
    label: "Home",
    screen: "home",
    icon: "view-dashboard-outline",
    iconActive: "view-dashboard",
    match: ["home"],
  },
  {
    key: "inventory",
    label: "Inventory",
    screen: "list",
    icon: "format-list-bulleted",
    iconActive: "format-list-bulleted-square",
    match: ["list", "detail", "itemHistory"],
  },
  {
    key: "usage",
    label: "Usage",
    screen: "materialUsage",
    icon: "chart-box-outline",
    iconActive: "chart-box",
    match: ["materialUsage"],
  },
  {
    key: "formulas",
    label: "Formulas",
    screen: "stainFormulas",
    icon: "palette-swatch-outline",
    iconActive: "palette-swatch",
    match: ["stainFormulas"],
  },
];

function nativeBottomInset() {
  if (Platform.OS === "web") return 0;
  const bottom = initialWindowMetrics?.insets?.bottom;
  if (typeof bottom === "number") return bottom;
  return Platform.OS === "ios" ? 34 : 0;
}

export default function MobileTabBar({ currentScreen, onNavigate, onReselect }) {
  const theme = useTheme();
  const activeColor = theme.dark ? colors.dark.onSecondaryContainer : colors.brand.navy;
  const idleColor = theme.dark ? colors.dark.textMuted : colors.light.textMuted;
  const barBg = theme.dark ? colors.dark.background : colors.light.background;
  const screen = String(currentScreen || "");

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: barBg,
          borderTopColor: theme.colors.outlineVariant,
          paddingBottom: Platform.OS === "web" ? undefined : nativeBottomInset(),
        },
      ]}
      accessibilityRole="tablist"
    >
      {TABS.map((tab) => {
        const selected = tab.match.includes(screen);
        const color = selected ? activeColor : idleColor;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            {...(Platform.OS === "web" ? { "aria-selected": selected } : null)}
            onPress={() => {
              if (selected) onReselect?.();
              else onNavigate?.(tab.screen);
            }}
            style={({ pressed }) => [
              styles.tab,
              pressed && styles.tabPressed,
            ]}
          >
            <Icon
              source={selected ? tab.iconActive : tab.icon}
              size={24}
              color={color}
            />
            <Text
              style={[
                styles.label,
                { color, fontWeight: selected ? "600" : "500" },
              ]}
              numberOfLines={1}
            >
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "stretch",
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    zIndex: 20,
    ...(Platform.OS === "web"
      ? { paddingBottom: "env(safe-area-inset-bottom, 0px)" }
      : null),
  },
  tab: {
    flex: 1,
    minHeight: MOBILE_TAB_BAR_BODY,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingTop: 6,
    paddingBottom: 4,
  },
  tabPressed: {
    opacity: 0.65,
  },
  label: {
    fontSize: 11,
    lineHeight: 13,
    fontFamily: fontFamily.sans,
  },
});
