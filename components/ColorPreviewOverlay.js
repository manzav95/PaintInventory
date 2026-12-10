import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Text, useTheme } from "react-native-paper";
import { fontFamily, layout as layoutTokens, radius } from "../theme/tokens";
import { popupSurfaceColor } from "../utils/themeColors";
import { useAppLayout } from "../utils/layout";
import { CUSTOM_TYPES } from "../utils/customStacks";
import StainGrain, { isStainType } from "./ui/StainGrain";

const FLY_IN_MS = 360;
const FLY_OUT_MS = 220;
const FADE_MS = 200;
const EASE_OUT = Easing.bezier(0.16, 1, 0.3, 1);
const NAME_H = 58;
const CUSTOM_NAME_H = 76;
const STAIN_EXTRA_H = 20;
const BOOK_ASPECT = 1.3;

function isCustomColorItem(item) {
  return CUSTOM_TYPES.includes(String(item?.type || "").toLowerCase());
}

function customNumberTitle(item) {
  const itemIdStr = item?.id != null ? String(item.id).trim() : "";
  const itemName = String(item?.name || "").trim();
  const externalCodeStr = String(item?.external_code || "").trim();
  if (/^\d{1,5}$/.test(itemIdStr)) {
    return `#${itemIdStr.padStart(4, "0")}`;
  }
  const fromName = itemName.match(/^#?(\d{1,5})\b/);
  if (fromName) return `#${fromName[1].padStart(4, "0")}`;
  if (/^\d{1,5}$/.test(externalCodeStr)) {
    return `#${externalCodeStr.padStart(4, "0")}`;
  }
  if (itemIdStr) {
    return itemIdStr.startsWith("#") ? itemIdStr : `#${itemIdStr}`;
  }
  return "";
}

function sameText(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function previewCopy(item) {
  const itemName = String(item?.name || "").trim();
  const colorLabel = String(item?.color_label || "").trim();
  const idStr = item?.id != null ? String(item.id) : "";
  if (isCustomColorItem(item)) {
    const code = customNumberTitle(item) || itemName || "Unnamed";
    const colorName =
      colorLabel && !sameText(colorLabel, code)
        ? colorLabel
        : itemName && !sameText(itemName, code)
          ? itemName
          : "";
    const company =
      colorLabel &&
      itemName &&
      !sameText(itemName, code) &&
      !sameText(itemName, colorLabel)
        ? itemName
        : "";
    return { title: code, colorName, company, idLine: "" };
  }
  return {
    title: itemName || "Unnamed",
    colorName: "",
    company: "",
    idLine: `ID: ${idStr || "—"}`,
  };
}

function colorBookChipBox(winW, sidebarW, desktop) {
  if (desktop) {
    const pane = Math.max(0, winW - sidebarW);
    // Shell pad + inventory page pad (both pagePadX) → color-book grid width
    const contentW = Math.min(
      layoutTokens.contentMaxWidth,
      Math.max(0, pane - layoutTokens.pagePadX * 4),
    );
    const gridInner = Math.max(0, contentW - 32);
    const width = (gridInner - 32) / 3;
    return { width, height: width / BOOK_ASPECT };
  }
  // Phone: large preview, 20% under full content width.
  const width = Math.max(0, winW - 32) * 0.8;
  return { width, height: width / BOOK_ASPECT };
}

function prefersReducedMotion() {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.matchMedia) {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function hostNode(node) {
  if (!node) return null;
  if (typeof node.getBoundingClientRect === "function") return node;
  if (typeof node.getNode === "function") {
    try {
      const n = node.getNode();
      if (n && typeof n.getBoundingClientRect === "function") return n;
    } catch {
      /* ignore */
    }
  }
  return node._nativeNode || node;
}

export function measureColorOrigin(node) {
  try {
    const el = hostNode(node);
    if (el && typeof el.getBoundingClientRect === "function") {
      const r = el.getBoundingClientRect();
      if (!(r.width > 1 && r.height > 1)) return null;
      let corner = 8;
      if (typeof getComputedStyle === "function") {
        const raw = parseFloat(getComputedStyle(el).borderTopLeftRadius);
        if (Number.isFinite(raw)) corner = raw;
      }
      return {
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        radius: corner,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function clearLegacyBlurStyles() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  document.getElementById("cure-color-preview-motion")?.remove();
}

export default function ColorPreviewOverlay({ item, origin, onClose }) {
  const theme = useTheme();
  const windowSize = useWindowDimensions();
  const { showPersistentSidebar, isNarrowDesktop, isDesktop } = useAppLayout();
  const winW =
    Platform.OS === "web" && typeof window !== "undefined"
      ? window.innerWidth
      : windowSize.width;
  const winH =
    Platform.OS === "web" && typeof window !== "undefined"
      ? window.innerHeight
      : windowSize.height;
  const progress = useRef(new Animated.Value(0)).current;
  const closing = useRef(false);
  const [veilOn, setVeilOn] = useState(false);
  const reduced = prefersReducedMotion();

  useEffect(() => {
    clearLegacyBlurStyles();
  }, []);

  useEffect(() => {
    closing.current = false;
    if (!item) {
      setVeilOn(false);
      return undefined;
    }
    if (reduced || !origin) {
      progress.setValue(1);
      setVeilOn(true);
      return undefined;
    }
    progress.setValue(0);
    setVeilOn(false);
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        setVeilOn(true);
        Animated.timing(progress, {
          toValue: 1,
          duration: FLY_IN_MS,
          easing: EASE_OUT,
          useNativeDriver: false,
        }).start();
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [item, origin, progress, reduced]);

  useEffect(() => {
    if (Platform.OS !== "web" || !item) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  const requestClose = () => {
    if (!item || closing.current) return;
    closing.current = true;
    setVeilOn(false);
    const finish = () => {
      closing.current = false;
      onClose?.();
    };
    if (reduced || !origin) {
      setTimeout(finish, FADE_MS);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: FLY_OUT_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (!finished) return;
      setTimeout(finish, 16);
    });
  };

  if (!item) return null;

  const bgHex = item.hex_color || "#e0e0e0";
  const copy = previewCopy(item);
  const isStain = isStainType(item.type);
  const isCustom = isCustomColorItem(item);
  const fill = popupSurfaceColor(theme);
  const sidebarW = showPersistentSidebar
    ? isNarrowDesktop
      ? layoutTokens.sidebarNarrowWidth
      : layoutTokens.sidebarWidth
    : 0;
  const nameH =
    (isCustom ? CUSTOM_NAME_H : NAME_H) + (isStain ? STAIN_EXTRA_H : 0);
  const book = colorBookChipBox(winW, sidebarW, isDesktop);
  const fromChip = origin && origin.width > 1 ? origin : null;
  let destW = Math.round(book.width);
  let destSwatchH = Math.round(book.height);
  let destH = destSwatchH + nameH;
  const maxH = Math.round(winH * 0.9);
  if (destH > maxH && destH > 0) {
    const scale = maxH / destH;
    destW = Math.round(destW * scale);
    destH = maxH;
  }
  const destX = Math.round(sidebarW + (winW - sidebarW - destW) / 2);
  const destY = Math.round((winH - destH) / 2);
  const from = fromChip || {
    x: destX,
    y: destY,
    width: destW,
    height: destH,
    radius: radius.lg,
  };
  const startRadius = from.radius != null ? from.radius : 8;

  const cardStyle = {
    position: "absolute",
    left: progress.interpolate({
      inputRange: [0, 1],
      outputRange: [from.x, destX],
    }),
    top: progress.interpolate({
      inputRange: [0, 1],
      outputRange: [from.y, destY],
    }),
    width: progress.interpolate({
      inputRange: [0, 1],
      outputRange: [from.width, destW],
    }),
    height: progress.interpolate({
      inputRange: [0, 1],
      outputRange: [from.height, destH],
    }),
    borderRadius: progress.interpolate({
      inputRange: [0, 1],
      outputRange: [startRadius, radius.lg],
    }),
    backgroundColor: fill,
    borderColor: theme.colors.outlineVariant,
    overflow: "hidden",
  };

  const chromeOpacity = progress.interpolate({
    inputRange: [0.52, 1],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });
  const nameHeight = progress.interpolate({
    inputRange: [0.4, 1],
    outputRange: [0, nameH],
    extrapolate: "clamp",
  });

  const card = (
    <Animated.View
      style={[styles.card, cardStyle]}
      accessibilityLabel="Color chip"
    >
      <View style={[styles.swatch, { backgroundColor: bgHex }]}>
        {isStain ? <StainGrain /> : null}
      </View>
      <Animated.View
        style={[
          styles.nameRow,
          {
            height: nameHeight,
            opacity: chromeOpacity,
            borderTopColor: theme.colors.outlineVariant,
          },
        ]}
      >
        <Text
          style={[styles.name, { color: theme.colors.onSurface }]}
          numberOfLines={2}
        >
          {copy.title}
        </Text>
        {copy.colorName ? (
          <Text
            style={[styles.sub, { color: theme.colors.onSurfaceVariant }]}
            numberOfLines={1}
          >
            {copy.colorName}
          </Text>
        ) : null}
        {copy.company ? (
          <Text
            style={[styles.company, { color: theme.colors.onSurfaceVariant }]}
            numberOfLines={1}
          >
            {copy.company}
          </Text>
        ) : null}
        {copy.idLine ? (
          <Text
            style={[styles.id, { color: theme.colors.onSurfaceVariant }]}
            numberOfLines={1}
          >
            {copy.idLine}
          </Text>
        ) : null}
        {isStain ? (
          <Text
            style={[styles.stainNote, { color: theme.colors.onSurfaceVariant }]}
            numberOfLines={1}
          >
            Approximate stain color · varies on wood
          </Text>
        ) : null}
      </Animated.View>
    </Animated.View>
  );

  if (Platform.OS === "web" && typeof document !== "undefined") {
    return createPortal(
      <div
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 10000,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(15, 22, 36, 0.42)",
            backdropFilter: "blur(12px)",
            WebkitBackdropFilter: "blur(12px)",
            opacity: veilOn ? 1 : 0,
            transition: `opacity ${FADE_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`,
            pointerEvents: "none",
          }}
        />
        <div
          aria-label="Dismiss color preview"
          onMouseDown={(e) => {
            e.preventDefault();
            requestClose();
          }}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            outline: "none",
            WebkitTapHighlightColor: "transparent",
            userSelect: "none",
          }}
        />
        {card}
      </div>,
      document.body,
    );
  }

  return (
    <Modal
      visible
      transparent
      animationType="none"
      onRequestClose={requestClose}
    >
      <View style={styles.root} pointerEvents="box-none">
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={requestClose}
          accessibilityLabel="Dismiss color preview"
        >
          <Animated.View
            pointerEvents="none"
            style={[
              styles.backdrop,
              {
                opacity: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 1],
                }),
              },
            ]}
          />
        </Pressable>
        {card}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fixedRoot: {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 10000,
  },
  root: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor:
      Platform.OS === "web" ? "rgba(15, 22, 36, 0.16)" : "rgba(15, 22, 36, 0.42)",
  },
  card: {
    borderWidth: 1,
    ...(Platform.OS === "web"
      ? { boxShadow: "0 8px 24px rgba(0,0,0,0.35)" }
      : {
          elevation: 8,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.3,
          shadowRadius: 8,
        }),
  },
  swatch: {
    flex: 1,
    width: "100%",
    position: "relative",
  },
  nameRow: {
    overflow: "hidden",
    paddingHorizontal: 16,
    justifyContent: "center",
    borderTopWidth: 1,
  },
  name: {
    fontSize: 18,
    fontWeight: "700",
  },
  sub: {
    fontSize: 13,
    fontWeight: "400",
    marginTop: 2,
  },
  id: {
    fontSize: 13,
    fontFamily: fontFamily.mono,
    marginTop: 2,
  },
  company: {
    fontSize: 11,
    fontWeight: "400",
    marginTop: 2,
  },
  stainNote: {
    fontSize: 11,
    fontWeight: "500",
    marginTop: 4,
  },
});
