import React, { useEffect, useId, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

export default function SkeletonShimmer({ dark }) {
  const progress = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  const id = "shine" + useId().replace(/[^a-z0-9]/gi, "");
  useEffect(() => {
    let active = true;
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1450,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    const toggle = (reduced) => {
      if (!active) return;
      loop.stop();
      loop.reset();
      progress.setValue(0);
      if (!reduced) loop.start();
    };
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      toggle,
    );
    AccessibilityInfo.isReduceMotionEnabled()
      .then(toggle)
      .catch(() => {});
    return () => {
      active = false;
      sub.remove();
      loop.stop();
    };
  }, [progress]);
  return (
    <Animated.View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: width ? 1 : 0,
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [-width, width],
              }),
            },
          ],
        },
      ]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor="white" stopOpacity={0} />
            <Stop
              offset=".5"
              stopColor="white"
              stopOpacity={dark ? 0.16 : 0.65}
            />
            <Stop offset="1" stopColor="white" stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}
