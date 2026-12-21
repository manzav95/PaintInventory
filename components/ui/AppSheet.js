import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { IconButton, Text, useTheme } from "react-native-paper";
import { initialWindowMetrics } from "react-native-safe-area-context";
import { layout, motion, radius, space, type } from "../../theme/tokens";
import { useAppLayout } from "../../utils/layout";
import { popupSurfaceColor } from "../../utils/themeColors";
import KeyboardScreen from "../KeyboardScreen";
import { useWebKeyboard } from "../../utils/useKeyboardBottomInset";

const OPEN_MS = motion.dialogMs || 220;
const CLOSE_MS = motion.overlayOutMs || 150;
const SHEET_CLOSE_MS = 240;
const EASE_OUT = Easing.out(Easing.cubic);

/** Extra sheet surface hidden below the screen so spring overshoot never shows a gap. */
const SKIRT = 48;
/** iOS-like spring: slight overshoot, settles quickly. */
const SPRING = { stiffness: 260, damping: 24, mass: 1 };
const DETENT_RATIO = { standard: 0.75, half: 0.5 };
/** How far ahead (ms) a release flick is projected when picking a detent. */
const FLING_PROJECT_MS = 180;

function safeInsets() {
  const insets = initialWindowMetrics?.insets;
  if (Platform.OS === "web") {
    return { top: 0, bottom: 0 };
  }
  return {
    top: insets?.top ?? (Platform.OS === "ios" ? 47 : 24),
    bottom: insets?.bottom ?? (Platform.OS === "ios" ? 34 : 0),
  };
}

function resolveDetent({ detent, snap, tall, stacked }) {
  if (detent === "standard" || detent === "half" || detent === "full") {
    return detent;
  }
  if (stacked) return "half";
  if (snap || tall) return "standard";
  return null;
}

/**
 * Bottom sheet on mobile portrait only.
 * Landscape, iPad, and desktop use a centered dialog.
 *
 * Detent sheets (`detent="standard"` ≈75%, `detent="half"` ≈50%, or
 * `detent="full"` for a full-page sheet; also
 * `tall` / `snap` / `stacked`) have a fixed height that the body fills, and
 * can be dragged by the handle/header up to full screen, back down, or away.
 * Without a detent the sheet sizes to its content and drags down to dismiss.
 * `receded` pushes a parent sheet back while a stacked sheet sits on top.
 */
export default function AppSheet({
  visible,
  onDismiss,
  title,
  subtitle,
  children,
  footer,
  dismissable = true,
  keyboard = false,
  size = "auto",
  scroll = true,
  snap = false,
  stacked = false,
  tall = false,
  detent,
  receded = false,
}) {
  const theme = useTheme();
  const { width, height: liveHeight, isMobilePortrait } = useAppLayout();
  // Web keyboards shrink the visible height while they slide in; sizing the sheet
  // from that made detents re-spring on every frame of the animation.
  const webKeyboard = useWebKeyboard();
  const settledHeight = useRef(liveHeight);
  if (!webKeyboard.open) settledHeight.current = liveHeight;
  const height = webKeyboard.open ? settledHeight.current : liveHeight;
  const [mounted, setMounted] = useState(!!visible);
  const translateY = useRef(new Animated.Value(height)).current;
  const vis = useRef(new Animated.Value(0)).current;
  const recede = useRef(new Animated.Value(receded ? 1 : 0)).current;
  const dialogScale = useRef(new Animated.Value(visible ? 1 : 0.96)).current;
  const backdrop = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const sheetH = useRef(Math.min(height, 480));
  const dismissing = useRef(false);
  const sheetMode = useRef(isMobilePortrait);
  sheetMode.current = isMobilePortrait;
  const tyNow = useRef(height);
  const visNow = useRef(0);
  const startPos = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const insets = safeInsets();
  const detentKey = isMobilePortrait
    ? resolveDetent({ detent, snap, tall, stacked })
    : null;
  const detentOn = !!detentKey;
  const detentOnRef = useRef(detentOn);
  detentOnRef.current = detentOn;

  const topGap = insets.top + (Platform.OS === "web" ? 12 : 8);
  // `full` opens already at the top (full-page sheet); others open at a ratio.
  const restH = detentOn
    ? detentKey === "full"
      ? Math.round(height - topGap)
      : Math.round(height * DETENT_RATIO[detentKey])
    : 0;
  const fullH = Math.max(restH + 1, height - topGap);
  const detentsRef = useRef({ rest: restH, full: fullH });
  detentsRef.current = { rest: restH, full: fullH };

  const maxWidth = isMobilePortrait
    ? width
    : size === "large" || snap
      ? Math.min(width - 48, 560)
      : Math.min(width - 48, layout.modalMaxWidthLg);
  const maxHeight = Math.round(height * (size === "large" ? 0.92 : 0.86));

  useEffect(() => {
    const a = translateY.addListener(({ value }) => {
      tyNow.current = value;
    });
    const b = vis.addListener(({ value }) => {
      visNow.current = value;
    });
    return () => {
      translateY.removeListener(a);
      vis.removeListener(b);
    };
  }, [translateY, vis]);

  useEffect(() => {
    Animated.spring(recede, {
      toValue: receded ? 1 : 0,
      ...SPRING,
      useNativeDriver: false,
    }).start();
  }, [receded, recede]);

  const springVis = (toValue, velocity = 0) => {
    Animated.spring(vis, {
      toValue,
      velocity,
      ...SPRING,
      useNativeDriver: false,
    }).start();
  };

  const animateOpen = () => {
    dismissing.current = false;
    if (sheetMode.current && detentOnRef.current) {
      vis.setValue(0);
      springVis(detentsRef.current.rest);
      return;
    }
    if (sheetMode.current) {
      translateY.setValue(sheetH.current || height);
      dialogScale.setValue(1);
      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          ...SPRING,
          useNativeDriver: false,
        }),
        Animated.timing(backdrop, {
          toValue: 1,
          duration: OPEN_MS,
          easing: EASE_OUT,
          useNativeDriver: false,
        }),
      ]).start();
      return;
    }
    translateY.setValue(0);
    dialogScale.setValue(0.96);
    Animated.parallel([
      Animated.timing(dialogScale, {
        toValue: 1,
        duration: OPEN_MS,
        easing: EASE_OUT,
        useNativeDriver: false,
      }),
      Animated.timing(backdrop, {
        toValue: 1,
        duration: OPEN_MS,
        easing: EASE_OUT,
        useNativeDriver: false,
      }),
    ]).start();
  };

  const animateClose = (after) => {
    if (dismissing.current) return;
    dismissing.current = true;
    const finish = ({ finished }) => {
      dismissing.current = false;
      if (finished) {
        setMounted(false);
        after?.();
      }
    };
    if (sheetMode.current && detentOnRef.current) {
      Animated.timing(vis, {
        toValue: 0,
        duration: SHEET_CLOSE_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: false,
      }).start(finish);
      return;
    }
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: sheetMode.current ? sheetH.current || height : 0,
        duration: sheetMode.current ? SHEET_CLOSE_MS : CLOSE_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: false,
      }),
      Animated.timing(dialogScale, {
        toValue: sheetMode.current ? 1 : 0.96,
        duration: CLOSE_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: false,
      }),
      Animated.timing(backdrop, {
        toValue: 0,
        duration: sheetMode.current ? SHEET_CLOSE_MS : CLOSE_MS,
        useNativeDriver: false,
      }),
    ]).start(finish);
  };

  useEffect(() => {
    if (visible) {
      setMounted(true);
      requestAnimationFrame(animateOpen);
      return undefined;
    }
    if (mounted) animateClose();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (!visible || !detentOn || dismissing.current) return;
    const cur = visNow.current;
    if (cur <= 0) return;
    springVis(cur > (restH + fullH) / 2 ? fullH : restH);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restH, fullH]);

  // Typing in a short sheet: give the form the whole screen.
  useEffect(() => {
    if (!visible || !keyboard || !detentOn || Platform.OS === "web") {
      return undefined;
    }
    const evt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const sub = Keyboard.addListener(evt, () => {
      if (visNow.current < detentsRef.current.full - 2) {
        springVis(detentsRef.current.full);
      }
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, keyboard, detentOn]);

  useEffect(() => {
    if (Platform.OS !== "web" || !webKeyboard.open) return;
    if (!visible || !keyboard || !detentOn || dismissing.current) return;
    if (visNow.current < detentsRef.current.full - 2) {
      springVis(detentsRef.current.full);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webKeyboard.open]);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const dismissableRef = useRef(dismissable);
  dismissableRef.current = dismissable;

  const requestDismiss = () => {
    if (!dismissableRef.current) return;
    onDismissRef.current?.();
  };

  /** Dismiss from a drag; spring back if the owner keeps the sheet open. */
  const dragDismiss = (settle) => {
    onDismissRef.current?.();
    setTimeout(() => {
      if (visibleRef.current && !dismissing.current) settle();
    }, 260);
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => {
          if (!sheetMode.current) return false;
          if (Math.abs(g.dy) < 5 || Math.abs(g.dy) <= Math.abs(g.dx)) {
            return false;
          }
          if (detentOnRef.current) return true;
          return dismissableRef.current && g.dy > 0;
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          if (detentOnRef.current) {
            vis.stopAnimation();
            startPos.current = visNow.current;
          } else {
            translateY.stopAnimation();
            startPos.current = tyNow.current;
          }
        },
        onPanResponderMove: (_, g) => {
          if (!sheetMode.current) return;
          if (detentOnRef.current) {
            const { full } = detentsRef.current;
            let next = startPos.current - g.dy;
            if (next > full) next = full + (next - full) * 0.25;
            if (!dismissableRef.current) {
              const { rest } = detentsRef.current;
              if (next < rest) next = rest - (rest - next) * 0.25;
            }
            vis.setValue(Math.max(0, next));
            return;
          }
          const next = startPos.current + g.dy;
          translateY.setValue(next >= 0 ? next : next * 0.25);
        },
        onPanResponderRelease: (_, g) => {
          if (!sheetMode.current) return;
          if (detentOnRef.current) {
            const { rest, full } = detentsRef.current;
            const upV = -g.vy;
            const cur = visNow.current;
            const projected = cur + upV * FLING_PROJECT_MS;
            const stops = dismissableRef.current ? [0, rest, full] : [rest, full];
            let target = stops[0];
            for (const s of stops) {
              if (Math.abs(s - projected) < Math.abs(target - projected)) {
                target = s;
              }
            }
            if (target === 0) {
              dragDismiss(() => springVis(rest));
              return;
            }
            springVis(target, upV);
            return;
          }
          const settle = () =>
            Animated.spring(translateY, {
              toValue: 0,
              ...SPRING,
              useNativeDriver: false,
            }).start();
          if (dismissableRef.current && (g.dy > 72 || g.vy > 1.1)) {
            dragDismiss(settle);
            return;
          }
          settle();
        },
        onPanResponderTerminate: () => {
          if (detentOnRef.current) {
            const { rest, full } = detentsRef.current;
            springVis(visNow.current > (rest + full) / 2 ? full : rest);
          } else {
            Animated.spring(translateY, {
              toValue: 0,
              ...SPRING,
              useNativeDriver: false,
            }).start();
          }
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translateY, vis],
  );

  if (!mounted) return null;

  const fill = popupSurfaceColor(theme);
  const headerDrag = isMobilePortrait ? pan.panHandlers : null;
  const bottomPad = isMobilePortrait
    ? Platform.OS === "web"
      ? 18
      : Math.max(28, insets.bottom)
    : space[4];
  const body = (
    <View style={[styles.body, detentOn && styles.bodyFill]}>
      {scroll ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={[styles.scroll, detentOn && styles.scrollFill]}
          contentContainerStyle={styles.scrollContent}
          bounces={false}
        >
          {children}
        </ScrollView>
      ) : (
        children
      )}
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );

  const recedeTransform = [
    {
      scale: recede.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 0.94],
      }),
    },
  ];

  let sheetMotion;
  let scrimOpacity;
  if (!isMobilePortrait) {
    sheetMotion = {
      opacity: backdrop,
      transform: [{ scale: dialogScale }],
    };
    scrimOpacity = backdrop;
  } else if (detentOn) {
    sheetMotion = {
      height: vis.interpolate({
        inputRange: [0, restH, fullH, fullH + 80],
        outputRange: [
          restH + SKIRT,
          restH + SKIRT,
          fullH + SKIRT,
          fullH + SKIRT + 20,
        ],
        extrapolate: "clamp",
      }),
      transform: [
        {
          translateY: vis.interpolate({
            inputRange: [0, restH],
            outputRange: [restH + SKIRT, 0],
            extrapolate: "clamp",
          }),
        },
        ...recedeTransform,
      ],
    };
    scrimOpacity = vis.interpolate({
      inputRange: [0, restH],
      outputRange: [0, 1],
      extrapolate: "clamp",
    });
  } else {
    sheetMotion = {
      maxHeight: maxHeight + SKIRT,
      transform: [{ translateY }, ...recedeTransform],
    };
    scrimOpacity = backdrop;
  }

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={dismissable ? requestDismiss : () => {}}
    >
      <View
        style={[
          styles.root,
          isMobilePortrait ? styles.rootSheet : styles.rootDialog,
        ]}
        pointerEvents="box-none"
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={dismissable ? requestDismiss : undefined}
          accessibilityLabel="Dismiss"
        >
          <Animated.View
            pointerEvents="none"
            style={[
              styles.scrim,
              stacked && styles.scrimStacked,
              { opacity: scrimOpacity },
            ]}
          />
        </Pressable>
        <Animated.View
          onLayout={(e) => {
            if (detentOnRef.current) return;
            sheetH.current = e.nativeEvent.layout.height || sheetH.current;
          }}
          style={[
            isMobilePortrait ? styles.sheet : styles.dialog,
            stacked && isMobilePortrait && styles.sheetStacked,
            {
              backgroundColor: fill,
              borderColor: theme.colors.outlineVariant,
              maxWidth,
              ...(isMobilePortrait
                ? { marginBottom: -SKIRT, paddingBottom: bottomPad + SKIRT }
                : { maxHeight, paddingBottom: bottomPad }),
            },
            sheetMotion,
          ]}
        >
          <View {...(headerDrag || {})}>
            {isMobilePortrait ? (
              <View
                style={styles.handleHit}
                accessibilityRole="adjustable"
                accessibilityLabel="Sheet grabber"
                accessibilityHint={
                  detentOn
                    ? "Drag up for full screen or down to close"
                    : "Drag down to close"
                }
              >
                <View
                  style={[
                    styles.handle,
                    { backgroundColor: theme.colors.onSurfaceVariant },
                  ]}
                />
              </View>
            ) : (
              <View style={styles.dialogSpacer} />
            )}
            {title || subtitle ? (
              <View style={styles.header}>
                <View style={styles.headerText}>
                  {title ? (
                    <Text
                      style={[styles.title, { color: theme.colors.onSurface }]}
                      numberOfLines={2}
                    >
                      {title}
                    </Text>
                  ) : null}
                  {subtitle ? (
                    <Text
                      style={[
                        styles.subtitle,
                        { color: theme.colors.onSurfaceVariant },
                      ]}
                      numberOfLines={3}
                    >
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
                {dismissable ? (
                  <IconButton
                    icon="close"
                    size={18}
                    onPress={requestDismiss}
                    accessibilityLabel="Close"
                    style={styles.closeBtn}
                  />
                ) : (
                  <View style={styles.closeBtn} />
                )}
              </View>
            ) : null}
          </View>
          {keyboard ? (
            <KeyboardScreen fill={detentOn}>{body}</KeyboardScreen>
          ) : (
            body
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

export function SheetAction({ title, detail, onPress, trailing, destructive }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        pressed && {
          backgroundColor: theme.dark
            ? "rgba(255,255,255,0.06)"
            : "rgba(0,0,0,0.04)",
        },
      ]}
    >
      <View style={styles.actionText}>
        <Text
          style={[
            styles.actionTitle,
            {
              color: destructive ? theme.colors.error : theme.colors.onSurface,
            },
          ]}
        >
          {title}
        </Text>
        {detail ? (
          <Text
            style={[
              styles.actionDetail,
              { color: theme.colors.onSurfaceVariant },
            ]}
          >
            {detail}
          </Text>
        ) : null}
      </View>
      {trailing}
    </Pressable>
  );
}

/** Side-by-side sheet options with a faint vertical rule between them. */
export function SheetChoiceRow({ items = [], theme }) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return null;
  return (
    <View style={styles.choiceRow}>
      {list.map((item, idx) => (
        <React.Fragment key={item.key || item.title || idx}>
          {idx > 0 ? (
            <View
              style={[
                styles.choiceRule,
                { backgroundColor: theme.colors.outline },
              ]}
            />
          ) : null}
          <Pressable
            onPress={item.onPress}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            style={({ pressed }) => [
              styles.choiceCell,
              pressed && {
                backgroundColor: theme.dark
                  ? "rgba(255,255,255,0.06)"
                  : "rgba(0,0,0,0.04)",
              },
            ]}
          >
            {item.trailing ? (
              <View style={styles.choiceTrailing}>{item.trailing}</View>
            ) : null}
            <Text
              style={[styles.choiceTitle, { color: theme.colors.onSurface }]}
              numberOfLines={2}
            >
              {item.title}
            </Text>
            {item.detail ? (
              <Text
                style={[
                  styles.choiceDetail,
                  { color: theme.colors.onSurfaceVariant },
                ]}
                numberOfLines={2}
              >
                {item.detail}
              </Text>
            ) : null}
          </Pressable>
        </React.Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
  },
  rootSheet: {
    justifyContent: "flex-end",
  },
  rootDialog: {
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 24,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  scrimStacked: {
    backgroundColor: "rgba(11, 14, 26, 0.32)",
  },
  sheet: {
    width: "100%",
    flexDirection: "column",
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? { boxShadow: "0 -8px 28px rgba(0,0,0,0.28)" }
      : null),
  },
  sheetStacked: {
    zIndex: 2,
    overflow: "visible",
    ...(Platform.OS === "web"
      ? { boxShadow: "0 -14px 40px rgba(0,0,0,0.5)" }
      : {
          elevation: 16,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: -10 },
          shadowOpacity: 0.42,
          shadowRadius: 22,
        }),
  },
  dialog: {
    width: "100%",
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? { boxShadow: "0 12px 40px rgba(0,0,0,0.32)" }
      : {
          elevation: 8,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 8 },
          shadowOpacity: 0.28,
          shadowRadius: 16,
        }),
  },
  handleHit: {
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 8,
  },
  dialogSpacer: {
    height: 8,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    opacity: 0.45,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: space[4],
    paddingBottom: 8,
    gap: 8,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    paddingTop: 6,
  },
  title: {
    ...type.sectionTitle,
  },
  subtitle: {
    ...type.body,
    marginTop: 4,
  },
  closeBtn: {
    margin: 0,
    width: 36,
    height: 36,
  },
  body: {
    minHeight: 0,
  },
  bodyFill: {
    flex: 1,
  },
  scroll: {
    maxHeight: 520,
  },
  scrollFill: {
    maxHeight: "100%",
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingBottom: space[4],
    gap: 0,
  },
  footer: {
    paddingHorizontal: space[4],
    paddingTop: 8,
    paddingBottom: 4,
    gap: 8,
  },
  action: {
    minHeight: 52,
    paddingVertical: 12,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  actionText: {
    flex: 1,
    minWidth: 0,
  },
  actionTitle: {
    ...type.bodyEmphasis,
  },
  actionDetail: {
    ...type.caption,
    marginTop: 2,
  },
  choiceRow: {
    flexDirection: "row",
    alignItems: "stretch",
    marginHorizontal: -space[2],
  },
  choiceRule: {
    width: 1,
    alignSelf: "stretch",
    marginVertical: 10,
  },
  choiceCell: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    paddingHorizontal: 8,
    gap: 4,
  },
  choiceTrailing: {
    marginBottom: 2,
  },
  choiceTitle: {
    ...type.bodyEmphasis,
    textAlign: "center",
  },
  choiceDetail: {
    ...type.caption,
    textAlign: "center",
  },
});
