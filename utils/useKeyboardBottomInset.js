import { useEffect, useState } from "react";
import { Platform } from "react-native";

const OPEN_MIN_PX = 120;
const INSET_STEP_PX = 24;

function editableFocused() {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  if (!el) return false;
  const tag = String(el.tagName || "").toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") {
    const type = String(el.type || "text").toLowerCase();
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(type);
  }
  return el.isContentEditable === true;
}

const CLOSED = { open: false, inset: 0 };

/**
 * Web virtual keyboard state from Visual Viewport.
 * `open` needs a focused text field plus a real height loss against the tallest
 * height seen at this width, so browser chrome and rotation never count.
 * `inset` is the keyboard height over the layout (0 when the browser already
 * shrank the layout for it). It ignores how far the page is panned and moves in
 * coarse steps, so padding never chases the browser's own scrolling.
 */
export function useWebKeyboard() {
  const [state, setState] = useState(CLOSED);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return undefined;
    const viewport = window.visualViewport;
    if (!viewport) return undefined;

    let baseWidth = window.innerWidth;
    let baseHeight = window.innerHeight;
    let settleTimer = null;
    let wasOpen = false;

    const revealFocused = () => {
      if (!editableFocused()) return;
      const el = document.activeElement;
      const rect = el.getBoundingClientRect?.();
      if (!rect) return;
      const visibleTop = viewport.offsetTop;
      const visibleBottom = viewport.offsetTop + viewport.height;
      if (rect.top >= visibleTop + 8 && rect.bottom <= visibleBottom - 8) return;
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
        /* ignore */
      }
    };

    const update = () => {
      if (window.innerWidth !== baseWidth) {
        baseWidth = window.innerWidth;
        baseHeight = window.innerHeight;
      } else if (!editableFocused()) {
        baseHeight = Math.max(baseHeight, window.innerHeight);
      }
      const lost = baseHeight - viewport.height;
      const open = editableFocused() && lost > OPEN_MIN_PX;
      const covered = Math.max(0, window.innerHeight - viewport.height);
      const inset = open ? Math.round(covered / INSET_STEP_PX) * INSET_STEP_PX : 0;
      setState((prev) =>
        prev.open === open && prev.inset === inset ? prev : open ? { open, inset } : CLOSED,
      );
      if (open && !wasOpen) window.setTimeout(revealFocused, 60);
      wasOpen = open;
    };

    const updateSoon = () => {
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(update, 120);
    };

    const onOrientation = () => {
      baseWidth = -1;
      updateSoon();
    };

    const onFocusIn = () => {
      if (wasOpen) window.setTimeout(revealFocused, 60);
      updateSoon();
    };

    update();
    viewport.addEventListener("resize", updateSoon);
    window.addEventListener("orientationchange", onOrientation);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", updateSoon);
    return () => {
      if (settleTimer) window.clearTimeout(settleTimer);
      viewport.removeEventListener("resize", updateSoon);
      window.removeEventListener("orientationchange", onOrientation);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", updateSoon);
    };
  }, []);

  return state;
}

/**
 * Web virtual-keyboard inset using Visual Viewport.
 * react-native-keyboard-controller is a no-op on web; this fills that gap
 * so phone/tablet browsers still lift fields above the keys.
 * Desktop hardware keyboards report 0.
 */
export default function useKeyboardBottomInset() {
  return useWebKeyboard().inset;
}
