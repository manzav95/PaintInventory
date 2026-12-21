import 'react-native-reanimated';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { SkeletonRows } from "./components/SkeletonBlock";
import { StyleSheet, View, Alert, Platform, Modal, TouchableOpacity } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import KeyboardScreen from './components/KeyboardScreen';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Provider as PaperProvider, ActivityIndicator, Text } from "react-native-paper";
import AppButton from "./components/ui/AppButton";
import AppSheet from "./components/ui/AppSheet";
import {
  findExactInventoryScanMatch,
  getScanRejectReason,
  scanRejectMessage,
} from './utils/itemLookup';
import showAlert from './utils/showAlert';
import showToast from './utils/showToast';
import confirmAction from './utils/confirmAction';
import { injectWebMotionStyles } from './utils/injectWebMotionStyles';
import { injectWebFonts } from './utils/injectWebFonts';
import ScreenTransition from './components/ScreenTransition';
import KeepAlivePane from './components/KeepAlivePane';
import FadeOverlay from './components/FadeOverlay';
import FadeIn from './components/FadeIn';
import ToastHost from './components/ToastHost';
import ConfirmHost from './components/ConfirmHost';
import FeedbackHost from './components/FeedbackHost';
import UserMessageHost from './components/UserMessageHost';
import { promptFeedback, getUnreadFeedbackCount, markFeedbackSeen, subscribeFeedbackChanged } from './utils/feedback';
// NFC support is available via NFCService, but NFC UI is currently hidden.
import NFCService from './services/nfcService';
import InventoryService from './services/inventoryService';
import AuditService from './services/auditService';
import { enqueueQuantityAction, syncPendingQuantity } from './utils/offlineQueue';
import { createTransactionId, isNetworkError } from './utils/transactionId';
import OrderService from './services/orderService';
import MaterialUsageService from './services/materialUsageService';
import config from './config';
import HexBackfillBanner from './components/HexBackfillBanner';
import { getValidHex } from './utils/colorUtils';
import {
  buildColorLookupQueries,
  lookupColorHex,
} from './utils/colorHexLookup';

/** Stack label for toasts — no external helper (Hermes-safe). */
function stackToastLabel(location) {
  const loc = String(location || '').trim();
  if (!loc) return '';
  const m = loc.toUpperCase().match(/(?:^C-|^CUSTOM-)?([A-Z])$/);
  return m?.[1] ? m[1] : loc;
}
import { trackScreen } from './services/usage';
import DashboardScreen from './screens/DashboardScreen';
import ScanScreen from './screens/ScanScreen';
import QRScanScreen from './screens/QRScanScreen';
import AddItemScreen from './screens/AddItemScreen';
import LoginScreen from './screens/LoginScreen';
import ItemDetailScreen from './screens/ItemDetailScreen';
import ItemTransactionHistoryScreen from './screens/ItemTransactionHistoryScreen';
import InventoryListScreen from './screens/InventoryListScreen';
import SettingsScreen from './screens/SettingsScreen';
import UpcomingOrdersScreen from './screens/UpcomingOrdersScreen';
import PlaceOrderScreen from './screens/PlaceOrderScreen';
import StockPlanningScreen from './screens/StockPlanningScreen';
import MessagesScreen from './screens/MessagesScreen';
import StainFormulasScreen from './screens/StainFormulasScreen';
import CheckInOutScreen from './screens/CheckInOutScreen';
import MaterialUsageScreen from './screens/MaterialUsageScreen';
import WasteTrackingScreen from './screens/WasteTrackingScreen';
import LineupScreen from './screens/LineupScreen';
import FinishingScreen from './screens/FinishingScreen';
import { useSampleAlert } from './services/finishing';
import JobSearchScreen from './screens/JobSearchScreen';
import DataSheetsScreen from './screens/DataSheetsScreen';
import ReportsScreen from './screens/ReportsScreen';
import OverviewScreen from './screens/OverviewScreen';
import LineupService from './services/lineupService';
import AppShell from './components/AppShell';
import AppSidebar from './components/AppSidebar';
import NotificationsBell from './components/NotificationsBell';
import { useAppLayout, shouldUseShell, getScreenTitle } from './utils/layout';
import { lightTheme, darkTheme } from './theme/createAppTheme';
import { colors } from './theme/tokens';
import {
  recordUserActivity,
  clearUserActivity,
  isAdminUser as isAdminAccount,
  isSalesRole,
} from './utils/idleSession';
import { loadAuthToken, clearAuthToken } from './utils/authToken';
import UpdateRequiredModal from './components/UpdateRequiredModal';
import {
  getLocalAppBuild,
  getLocalReleaseChanges,
  fetchRemoteAppVersion,
  getSeenReleaseBuild,
} from './utils/appVersion';
import useIdleLogout from './utils/useIdleLogout';
import LoginLogService from './services/loginLogService';

const AUDIT_LOGS_CACHE_KEY = '@paint_inventory_audit_logs_v1';
const AUDIT_LOGS_FETCH_LIMIT = 750;
const RECEIVE_ORDERS_CACHE_KEY = '@paint_inventory_receive_orders_v1';

/** Web addresses for screens that open on their own. Item detail and an in-progress check-in stay off the URL. */
const WEB_SCREEN_HASH = {
  home: '/dashboard',
  list: '/inventory',
  qrscan: '/check-in',
  add: '/add-item',
  placeOrder: '/place-order',
  stockPlanning: '/stock',
  orders: '/orders',
  stainFormulas: '/stain-formulas',
  finishing: '/finishing',
  stainSamples: '/stain-samples',
  jobSearch: '/job-search',
  dataSheets: '/data-sheets',
  messages: '/messages',
  materialUsage: '/material-usage',
  wasteTracking: '/waste-tracking',
  lineup: '/lineup',
  reports: '/reports',
  overview: '/overview',
  settings: '/settings',
};

const WEB_HASH_SCREEN = {
  '/': 'home',
  '/dashboard': 'home',
  '/inventory': 'list',
  '/check-in': 'qrscan',
  '/add-item': 'add',
  '/place-order': 'placeOrder',
  '/stock': 'stockPlanning',
  '/orders': 'orders',
  '/stain-formulas': 'stainFormulas',
  '/finishing': 'finishing',
  '/stain-samples': 'stainSamples',
  '/job-search': 'jobSearch',
  '/data-sheets': 'dataSheets',
  '/messages': 'messages',
  '/material-usage': 'materialUsage',
  '/waste-tracking': 'wasteTracking',
  '/lineup': 'lineup',
  '/reports': 'reports',
  '/overview': 'overview',
  '/settings': 'settings',
};

const ADMIN_WEB_SCREENS = new Set([
  'add',
  'placeOrder',
  'stockPlanning',
  'orders',
  'messages',
  'reports',
  'overview',
]);

function salesCanOpenScreen(screen) {
  return (
    screen === 'list' ||
    screen === 'settings' ||
    screen === 'dataSheets' ||
    screen === 'login'
  );
}

function normalizeWebHash(raw) {
  const hash = String(raw || '').replace(/^#/, '') || '/';
  const path = (hash.startsWith('/') ? hash : `/${hash}`).split('?')[0];
  return path.replace(/\/+$/, '') || '/';
}

function screenFromWebHash(raw, { isAdmin, isSales }) {
  const screen = WEB_HASH_SCREEN[normalizeWebHash(raw)];
  if (!screen) return null;
  if (isSales && !salesCanOpenScreen(screen)) return null;
  if (ADMIN_WEB_SCREENS.has(screen) && !isAdmin) return null;
  return screen;
}

export default function App() {
  const isWeb = Platform.OS === 'web';
  const {
    showPersistentSidebar,
    isNarrowDesktop,
    isWebDesktop,
    showCheckInOutNav,
  } = useAppLayout();

  const [currentScreen, setCurrentScreen] = useState('home');
  const [previousScreen, setPreviousScreen] = useState('home');
  const [nfcStatus, setNfcStatus] = useState({ isSupported: false, isEnabled: false });
  const [selectedItem, setSelectedItem] = useState(null);
  const [scannedItem, setScannedItem] = useState(null); // Item found from QR scan
  const [inventory, setInventory] = useState([]);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [materialUsageOvertime, setMaterialUsageOvertime] = useState(false);
  const [wastePriceSettings, setWastePriceSettings] = useState(null);
  const [userName, setUserName] = useState(null);
  const [userRole, setUserRole] = useState('user');
  const [sessionReady, setSessionReady] = useState(false);
  const [updateRequired, setUpdateRequired] = useState(false);
  const [updateBuild, setUpdateBuild] = useState(0);
  const [updateChanges, setUpdateChanges] = useState([]);
  const [whatsNewVisible, setWhatsNewVisible] = useState(false);
  const isAdminUser = isAdminAccount(userName) || userRole === 'admin';
  const isSales = isSalesRole(userRole) && !isAdminUser;
  /** Admin can preview the standard-user UI without signing out. */
  const [previewStandardView, setPreviewStandardView] = useState(false);
  const isAdmin = isAdminUser && !previewStandardView;
  useEffect(() => {
    if (!isWeb || !sessionReady || !userName || currentScreen === 'login' || previewStandardView || updateRequired) return;
    return trackScreen(userName, {
      screen: currentScreen,
      role: isAdmin ? 'admin' : isSales ? 'sales' : 'standard',
      layout: showPersistentSidebar ? 'desktop' : 'compact',
    });
  }, [isWeb, sessionReady, userName, currentScreen, previewStandardView, updateRequired, isAdmin, isSales, showPersistentSidebar]);
  const sampleAlerts = useSampleAlert(userName, sessionReady && isAdmin && currentScreen !== 'stainSamples');
  const actorName = isAdminAccount(userName) ? 'Admin' : (userName || 'unknown');
  const [pendingFeedbackCount, setPendingFeedbackCount] = useState(0);
  const [userMessageCount, setUserMessageCount] = useState(0);
  const prevPendingFeedbackRef = useRef(null);
  const currentScreenRef = useRef(currentScreen);
  currentScreenRef.current = currentScreen;
  const idleLogoutTriggeredRef = useRef(false);
  const [isDarkMode, setIsDarkMode] = useState(true); // Default to dark mode
  const [isRefreshing, setIsRefreshing] = useState(false);
  /** Bumped on shell refresh so form screens can reset date/time inputs to now. */
  const [formRefreshKey, setFormRefreshKey] = useState(0);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [actionLoadingMessage, setActionLoadingMessage] = useState('');
  /** Admin background job: fill missing custom color hex codes. */
  const [hexBackfillJob, setHexBackfillJob] = useState(null);
  const hexBackfillRunningRef = useRef(false);
  const [scanLookupLoading, setScanLookupLoading] = useState(false);
  const [showAdminItemDialog, setShowAdminItemDialog] = useState(false);
  const [onOrderSummary, setOnOrderSummary] = useState({});
  /** Cached PO list (Receive PO modal + Purchase Orders page) — background load, refresh on demand. */
  const [receiveOrdersCache, setReceiveOrdersCache] = useState(null);
  const [receiveOrdersLoading, setReceiveOrdersLoading] = useState(false);
  const receiveOrdersFetchStarted = useRef(false);
  /** Cached audit logs (dashboard stats, inventory analytics, transaction history). */
  const [auditLogsCache, setAuditLogsCache] = useState(null);
  const [auditLogsLoading, setAuditLogsLoading] = useState(false);
  const auditLogsRequestId = useRef(0);
  /** Bumped when shell refresh finishes so kept-alive screens reset paging / local windows. */
  const [dataRefreshKey, setDataRefreshKey] = useState(0);
  const [materialUsageLogsCache, setMaterialUsageLogsCache] = useState([]);
  const recycleSyncInFlight = useRef(false);
  const jobHistorySyncInFlight = useRef(false);
  const [recycleDueFilter, setRecycleDueFilter] = useState(false);
  const [lowStockFilter, setLowStockFilter] = useState(false);
  const [ordersInitialFilter, setOrdersInitialFilter] = useState(null); // null | 'existing' | 'back_orders' | 'late_orders' | 'completed'
  const [formulaFocusId, setFormulaFocusId] = useState(null);
  const [inventoryViewState, setInventoryViewState] = useState({
    viewMode: 'inventory', // 'inventory' | 'colorBook'
    bookFilter: 'standard', // 'standard' | 'custom'
    scrollOffset: 0,
  });
  const [materialUsageVisited, setMaterialUsageVisited] = useState(false);
  const [formulasVisited, setFormulasVisited] = useState(false);
  const [inventoryVisited, setInventoryVisited] = useState(false);
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const [lineupAlert, setLineupAlert] = useState(null);
  const lineupAlertInitializedRef = useRef(false);
  const paperTheme = isDarkMode ? darkTheme : lightTheme;
  const embeddedInShell = shouldUseShell(currentScreen);

  useEffect(() => {
    if (currentScreen === 'materialUsage') {
      setMaterialUsageVisited(true);
    }
    if (currentScreen === 'stainFormulas') {
      setFormulasVisited(true);
    }
    if (currentScreen === 'list') {
      setInventoryVisited(true);
    }
  }, [currentScreen]);

  useEffect(() => {
    if (showPersistentSidebar) setNavDrawerOpen(false);
  }, [showPersistentSidebar]);

  // Poll for new lineup posts and alert other users
  useEffect(() => {
    if (!userName || isSales) {
      lineupAlertInitializedRef.current = false;
      setLineupAlert(null);
      return undefined;
    }
    const LINEUP_SEEN_KEY = "lineup_alert_seen_id";
    let cancelled = false;

    const sameLineupUser = (a, b) =>
      String(a || "")
        .trim()
        .toLowerCase() ===
      String(b || "")
        .trim()
        .toLowerCase();

    const checkLineupAlert = async () => {
      try {
        const latest = await LineupService.latest();
        if (cancelled || !latest?.id) return;

        const seenRaw = await AsyncStorage.getItem(LINEUP_SEEN_KEY);
        const seenId = seenRaw != null ? parseInt(seenRaw, 10) : null;

        if (!lineupAlertInitializedRef.current) {
          lineupAlertInitializedRef.current = true;
          if (seenId == null || Number.isNaN(seenId)) {
            await AsyncStorage.setItem(LINEUP_SEEN_KEY, String(latest.id));
            return;
          }
        }

        if (seenId === latest.id) return;

        // Poster already knows; users already on Lineup don't need a popup
        if (
          sameLineupUser(latest.user_name, actorName) ||
          currentScreenRef.current === "lineup"
        ) {
          await AsyncStorage.setItem(LINEUP_SEEN_KEY, String(latest.id));
          setLineupAlert(null);
          return;
        }

        setLineupAlert(latest);
      } catch {
        // Silent — lineup alert is best-effort
      }
    };

    checkLineupAlert();
    const interval = setInterval(checkLineupAlert, 12000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [userName, isSales, actorName]);

  // Admin: unseen feedback badge + toast when new messages arrive
  useEffect(() => {
    if (!isAdmin || !userName) {
      setPendingFeedbackCount(0);
      prevPendingFeedbackRef.current = null;
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const n = Math.max(0, Number(await getUnreadFeedbackCount()) || 0);
        if (cancelled) return;
        const prev = prevPendingFeedbackRef.current;
        prevPendingFeedbackRef.current = n;
        setPendingFeedbackCount(n);
        if (prev != null && n > prev) {
          const added = n - prev;
          showToast({
            title: added === 1 ? "New message" : "New messages",
            message:
              added === 1
                ? "Someone sent feedback. Open Messages to review."
                : `${added} new feedback messages waiting.`,
            duration: 4500,
          });
        }
      } catch {
        /* ignore — badge is best-effort */
      }
    };
    refresh();
    const interval = setInterval(refresh, 20000);
    const unsub = subscribeFeedbackChanged(refresh);
    return () => {
      cancelled = true;
      clearInterval(interval);
      unsub();
    };
  }, [isAdmin, userName]);

  const [orderSearch, setOrderSearch] = useState('');
  const navigateTo = (screen, options = {}) => {
    if (screen === 'placeOrder') setOrderSearch(options.orderSearch || '');
    setNavDrawerOpen(false);
    if (isSales && !salesCanOpenScreen(screen)) {
      return;
    }
    if ((screen === 'reports' || screen === 'messages' || screen === 'overview') && !isAdmin) {
      return;
    }
    if (screen === 'materialUsage') {
      setMaterialUsageVisited(true);
    }
    if (screen === 'stainFormulas') {
      setFormulasVisited(true);
    }
    if (screen === 'messages' && isAdmin) {
      // Clear Messages highlight as soon as admin opens the inbox
      setPendingFeedbackCount(0);
      prevPendingFeedbackRef.current = 0;
      markFeedbackSeen().catch(() => {});
    }
    if (Object.prototype.hasOwnProperty.call(options, 'ordersInitialFilter')) {
      setOrdersInitialFilter(options.ordersInitialFilter);
    } else if (screen === 'orders') {
      setOrdersInitialFilter(null);
    }
    if (Object.prototype.hasOwnProperty.call(options, 'formulaFocusId')) {
      setFormulaFocusId(options.formulaFocusId);
    } else if (screen === 'stainFormulas') {
      setFormulaFocusId(null);
    }
    setPreviousScreen(currentScreen);
    setCurrentScreen(screen);
  };

  const dismissLineupAlert = async (openLineup = false) => {
    const id = lineupAlert?.id;
    if (id != null) {
      try {
        await AsyncStorage.setItem("lineup_alert_seen_id", String(id));
      } catch {
        // ignore
      }
    }
    setLineupAlert(null);
    if (openLineup) navigateTo("lineup");
  };

  // When we have a logged-in user, try to sync any offline check-in/out actions.
  useEffect(() => {
    if (!actorName) return;
    (async () => {
      try {
        const result = await syncPendingQuantity(actorName);
        if (result.synced > 0) {
          await loadInventory();
        }
      } catch (e) {
        console.error('Error syncing offline transactions:', e);
      }
    })();
  }, [actorName]);

  useEffect(() => {
    initializeApp();
    loadInventory();
    loadUser();
    loadThemePreference();
    if (Platform.OS === 'web') {
      injectWebFonts();
      injectWebMotionStyles();
    }
  }, []);

  useEffect(() => {
    if (
      (currentScreen === 'reports' ||
        currentScreen === 'messages' ||
        currentScreen === 'overview') &&
      userName &&
      !isAdmin
    ) {
      setCurrentScreen('home');
    }
  }, [currentScreen, userName, isAdmin]);

  useEffect(() => {
    if (!isSales || !userName) return;
    if (!salesCanOpenScreen(currentScreen)) {
      setCurrentScreen('list');
    }
  }, [isSales, userName, currentScreen]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const titles = {
        materialUsage: 'Material Usage',
        wasteTracking: 'Waste Tracking',
        lineup: 'Lineup',
        orders: 'Purchase Orders',
        placeOrder: 'Place Order',
        stockPlanning: 'Stock & week order',
        stainFormulas: 'Formulas',
        finishing: 'Finishing',
        stainSamples: 'Stain samples',
        jobSearch: 'Job search',
        dataSheets: 'Data sheets',
        messages: 'Messages',
        list: 'Inventory',
        qrscan: 'Check In / Check Out',
        add: 'Add Item',
        reports: 'Reports',
        overview: 'Overview',
        settings: 'Settings',
        home: 'Dashboard',
      };
      document.title = titles[currentScreen] || 'CURE';
    }
  }, [currentScreen]);

  const openHashedScreen = (screen) => {
    if (!screen) return null;
    if (screen === 'materialUsage') setMaterialUsageVisited(true);
    if (screen === 'stainFormulas') setFormulasVisited(true);
    if (screen === 'messages' && isAdminUser) {
      setPendingFeedbackCount(0);
      prevPendingFeedbackRef.current = 0;
      markFeedbackSeen().catch(() => {});
    }
    if (screen === 'orders') setOrdersInitialFilter(null);
    return screen;
  };

  useEffect(() => {
    if (!isWeb || typeof window === 'undefined' || !sessionReady || !userName) return;
    if (currentScreen === 'login') return;
    const hashPath = WEB_SCREEN_HASH[currentScreen];
    if (!hashPath) return;
    const nextHash = `#${hashPath}`;
    if (window.location.hash === nextHash) return;
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search || ''}${nextHash}`,
    );
  }, [isWeb, sessionReady, userName, currentScreen]);

  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return undefined;
    const applyHash = () => {
      if (!userName) return;
      const screen = screenFromWebHash(window.location.hash, { isAdmin, isSales });
      if (!screen || screen === currentScreenRef.current) return;
      openHashedScreen(screen);
      setPreviousScreen(currentScreenRef.current);
      setNavDrawerOpen(false);
      setCurrentScreen(screen);
    };
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [isWeb, userName, isAdmin, isSales]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return undefined;
    const id = "app-viewport-lock-style";
    if (!document.getElementById(id)) {
      const style = document.createElement("style");
      style.id = id;
      style.textContent = `
        html, body, #root {
          height: 100%;
          max-height: 100%;
          overflow: hidden;
          overscroll-behavior: none;
        }
        #root {
          display: flex;
          flex-direction: column;
        }
      `;
      document.head.appendChild(style);
    }
    const meta = document.querySelector('meta[name="viewport"]');
    if (meta && !String(meta.content || "").includes("viewport-fit")) {
      meta.content = `${meta.content || "width=device-width, initial-scale=1"}, viewport-fit=cover`;
    }
    // iOS scrolls the locked page for rotation and focused fields; put it back once nobody is typing.
    const typing = () => {
      const el = document.activeElement;
      const tag = String(el?.tagName || "").toLowerCase();
      return tag === "input" || tag === "textarea" || el?.isContentEditable === true;
    };
    let timer = null;
    const resetPageScroll = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (typing()) return;
        if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
        if (document.documentElement.scrollTop) document.documentElement.scrollTop = 0;
        if (document.body.scrollTop) document.body.scrollTop = 0;
      }, 150);
    };
    // iOS Safari zooms and pans into any field under 16px; bump small ones before the tap focuses them.
    const noZoomOnFocus = (event) => {
      const el = event.target;
      const tag = String(el?.tagName || "").toLowerCase();
      if (tag !== "input" && tag !== "textarea" && tag !== "select") return;
      if (parseFloat(window.getComputedStyle(el).fontSize) < 16) {
        el.style.fontSize = "16px";
      }
    };
    window.addEventListener("orientationchange", resetPageScroll);
    window.addEventListener("resize", resetPageScroll);
    window.addEventListener("scroll", resetPageScroll, { passive: true });
    document.addEventListener("focusout", resetPageScroll);
    document.addEventListener("touchstart", noZoomOnFocus, { capture: true, passive: true });
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("touchstart", noZoomOnFocus, { capture: true });
      window.removeEventListener("orientationchange", resetPageScroll);
      window.removeEventListener("resize", resetPageScroll);
      window.removeEventListener("scroll", resetPageScroll);
      document.removeEventListener("focusout", resetPageScroll);
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const bg = paperTheme.colors.background;
      document.body.style.backgroundColor = bg;
      document.documentElement.style.backgroundColor = bg;
    }
  }, [paperTheme.colors.background]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const id = 'hide-desktop-scrollbars-style';
    if (!document.getElementById(id)) {
      const style = document.createElement('style');
      style.id = id;
      style.textContent = `
        body.hide-desktop-scrollbars ::-webkit-scrollbar { display: none; }
        body.hide-desktop-scrollbars * { scrollbar-width: none; -ms-overflow-style: none; }
      `;
      document.head.appendChild(style);
    }
    if (isWebDesktop) {
      document.body.classList.add('hide-desktop-scrollbars');
    } else {
      document.body.classList.remove('hide-desktop-scrollbars');
    }
    return () => document.body.classList.remove('hide-desktop-scrollbars');
  }, [isWebDesktop]);

  const loadThemePreference = async () => {
    try {
      const raw = await AsyncStorage.getItem('@inventory_dark_mode');
      if (raw === null) {
        // Default to dark mode if no preference is stored
        setIsDarkMode(true);
        return;
      }
      setIsDarkMode(raw === 'true');
    } catch (error) {
      console.error('Load theme preference error:', error);
      // Default to dark mode on error
      setIsDarkMode(true);
    }
  };

  const toggleDarkMode = async () => {
    const next = !isDarkMode;
    setIsDarkMode(next);
    try {
      await AsyncStorage.setItem('@inventory_dark_mode', String(next));
    } catch (error) {
      console.error('Save theme preference error:', error);
    }
  };

  const persistRole = async (name, role) => {
    const storedRole = isAdminAccount(name) || role === 'admin'
      ? 'admin'
      : isSalesRole(role)
        ? 'sales'
        : 'user';
    setUserRole(storedRole);
    await AsyncStorage.setItem('@inventory_user_role', storedRole);
  };

  const checkAppVersion = useCallback(async () => {
    try {
      const remote = await fetchRemoteAppVersion();
      const local = getLocalAppBuild();
      if (remote.build > 0 && local > 0 && remote.build > local) {
        setUpdateBuild(remote.build);
        setUpdateChanges(
          remote.changes.length ? remote.changes : getLocalReleaseChanges(),
        );
        setUpdateRequired(true);
        setWhatsNewVisible(false);
      }
    } catch {
      // Offline / API down: do not block the session.
    }
  }, []);

  const loadUser = async () => {
    try {
      const stored = await AsyncStorage.getItem('@inventory_user_name');
      const storedRole = await AsyncStorage.getItem('@inventory_user_role');
      if (stored) {
        // Persist session across refresh; only Sign out clears login.
        await recordUserActivity();
        idleLogoutTriggeredRef.current = false;
        setUserName(stored);
        await loadAuthToken();
        const restoredRole = isAdminAccount(stored) || storedRole === 'admin'
          ? 'admin'
          : isSalesRole(storedRole)
            ? 'sales'
            : 'user';
        setUserRole(restoredRole);
        const admin = restoredRole === 'admin';
        const sales = restoredRole === 'sales';
        const hashed = isWeb
          ? screenFromWebHash(window.location.hash, { isAdmin: admin, isSales: sales })
          : null;
        if (hashed === 'materialUsage') setMaterialUsageVisited(true);
        if (hashed === 'stainFormulas') setFormulasVisited(true);
        setCurrentScreen(hashed || (admin ? 'home' : 'list'));
      } else {
        setCurrentScreen('login');
      }
    } catch (error) {
      console.error('Load user error:', error);
      setCurrentScreen('login');
    } finally {
      setSessionReady(true);
    }
  };

  const handleLogin = async (name, role) => {
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    await AsyncStorage.setItem('@inventory_user_name', trimmed);
    await persistRole(trimmed, role);
    await recordUserActivity();
    LoginLogService.recordLogin(trimmed).catch(() => {});
    idleLogoutTriggeredRef.current = false;
    setPreviewStandardView(false);
    setUserName(trimmed);
    const admin = isAdminAccount(trimmed) || role === 'admin';
    const sales = isSalesRole(role) && !admin;
    const hashed = isWeb
      ? screenFromWebHash(window.location.hash, { isAdmin: admin, isSales: sales })
      : null;
    if (hashed === 'materialUsage') setMaterialUsageVisited(true);
    if (hashed === 'stainFormulas') setFormulasVisited(true);
    setCurrentScreen(hashed || (admin ? 'home' : 'list'));
  };

  const handleSwitchUser = async () => {
    await AsyncStorage.removeItem('@inventory_user_name');
    await AsyncStorage.removeItem('@inventory_user_role');
    await clearAuthToken();
    await clearUserActivity();
    setPreviewStandardView(false);
    setUserName(null);
    setUserRole('user');
    setSelectedItem(null);
    setPreviousScreen('home');
    setMaterialUsageVisited(false);
    setCurrentScreen('login');
    if (isWeb && typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search || ''}`,
      );
    }
  };

  const handleIdleLogout = useCallback(async () => {
    if (idleLogoutTriggeredRef.current) return;
    idleLogoutTriggeredRef.current = true;
    await AsyncStorage.removeItem('@inventory_user_name');
    await AsyncStorage.removeItem('@inventory_user_role');
    await clearAuthToken();
    await clearUserActivity();
    setUserName(null);
    setUserRole('user');
    setSelectedItem(null);
    setPreviousScreen('home');
    setMaterialUsageVisited(false);
    setCurrentScreen('login');
    if (isWeb && typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search || ''}`,
      );
    }
    Alert.alert(
      'Session ended',
      'You were logged out after 2 hours of inactivity.',
    );
  }, []);

  const idleTouchCaptureProps = useIdleLogout(userName, handleIdleLogout);

  const initializeApp = async () => {
    try {
      // NFC initialization is disabled for now; app runs as QR + manual only.
      setNfcStatus({ isSupported: false, isEnabled: false });
    } catch (error) {
      console.error('App initialization error:', error);
      setNfcStatus({ isSupported: false, isEnabled: false, error: error.message });
    }
  };

  const runWithLoading = async (message, fn) => {
    setActionLoadingMessage(message || '');
    setIsActionLoading(true);
    try {
      await fn();
    } finally {
      setIsActionLoading(false);
      setActionLoadingMessage('');
    }
  };

  const refreshReceiveOrders = useCallback(async (force = false, showError = force) => {
    if (receiveOrdersLoading && !force) return;
    if (!force && receiveOrdersCache !== null) return;
    setReceiveOrdersLoading(true);
    try {
      const list = await OrderService.getOrders(200, { throwOnError: true });
      const next = Array.isArray(list) ? list : [];
      setReceiveOrdersCache(next);
      AsyncStorage.setItem(RECEIVE_ORDERS_CACHE_KEY, JSON.stringify(next)).catch(
        () => {},
      );
      receiveOrdersFetchStarted.current = true;
    } catch (e) {
      console.error('Error prefetching receive PO list:', e);
      if (showError) {
        Alert.alert('Error', e?.message || 'Could not load orders.');
      }
    } finally {
      setReceiveOrdersLoading(false);
    }
  }, [receiveOrdersCache, receiveOrdersLoading]);

  // Show the last PO list immediately, then replace it with a fresh server copy.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(RECEIVE_ORDERS_CACHE_KEY);
        if (!cancelled && raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            setReceiveOrdersCache((prev) => (prev == null ? parsed : prev));
          }
        }
      } catch (_) {
        /* ignore corrupt cache */
      }
      if (!cancelled) {
        refreshReceiveOrders(true, false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Intentionally once on mount — refreshReceiveOrders identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshAuditLogs = useCallback(async (force = false) => {
    if (auditLogsLoading && !force) return;
    if (!force && auditLogsCache !== null) return;
    const requestId = ++auditLogsRequestId.current;
    setAuditLogsLoading(true);
    try {
      const [logs, usage] = await Promise.all([
        AuditService.list(AUDIT_LOGS_FETCH_LIMIT),
        MaterialUsageService.list(null, 2000).catch(() => []),
      ]);
      // Ignore stale responses if a newer refresh already started.
      if (requestId !== auditLogsRequestId.current) return;
      const next = Array.isArray(logs) ? logs : [];
      setAuditLogsCache(next);
      setMaterialUsageLogsCache(Array.isArray(usage) ? usage : []);
      AsyncStorage.setItem(AUDIT_LOGS_CACHE_KEY, JSON.stringify(next)).catch(
        () => {},
      );
    } catch (e) {
      console.error('Error prefetching audit logs:', e);
      if (force && requestId === auditLogsRequestId.current) {
        Alert.alert('Error', e?.message || 'Could not load activity history.');
      }
    } finally {
      if (requestId === auditLogsRequestId.current) {
        setAuditLogsLoading(false);
      }
    }
  }, [auditLogsCache, auditLogsLoading]);

  // Hydrate audit cache from disk, then refresh from network in background.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(AUDIT_LOGS_CACHE_KEY);
        if (!cancelled && raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length) {
            setAuditLogsCache((prev) => (prev == null ? parsed : prev));
          }
        }
      } catch (_) {
        /* ignore corrupt cache */
      }
      if (!cancelled) {
        refreshAuditLogs(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Intentionally once on mount — refreshAuditLogs identity changes; we force-refresh once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Background prefetch for logged-in session (no-op if caches already warm).
  useEffect(() => {
    if (!userName) return;
    refreshReceiveOrders(false);
    refreshAuditLogs(false);
  }, [userName, refreshReceiveOrders, refreshAuditLogs]);

  useEffect(() => {
    if (!userName || updateRequired) return undefined;
    let cancelled = false;
    (async () => {
      const local = getLocalAppBuild();
      const notes = getLocalReleaseChanges();
      if (!local || notes.length === 0) return;
      const seen = await getSeenReleaseBuild();
      if (cancelled || seen >= local) return;
      setUpdateBuild(local);
      setUpdateChanges(notes);
      setWhatsNewVisible(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [userName, updateRequired]);

  useEffect(() => {
    checkAppVersion();
    const id = setInterval(checkAppVersion, 45000);
    const onFocus = () => {
      checkAppVersion();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      document.addEventListener?.('visibilitychange', onFocus);
    }
    return () => {
      clearInterval(id);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
        document.removeEventListener?.('visibilitychange', onFocus);
      }
    };
  }, [checkAppVersion]);

  const loadInventory = async (showLoading = false, { refreshCaches = false } = {}) => {
    try {
      checkAppVersion();
      if (showLoading) {
        setIsRefreshing(true);
      }

      // Critical path: inventory + lightweight summaries only.
      // Heavy audit / receive-order caches refresh in the background so the
      // spinner clears as soon as the list is usable.
      const [items, ot, summary, wastePrices] = await Promise.all([
        InventoryService.getAllItems(),
        MaterialUsageService.getOvertime().catch((e) => {
          console.error('Error loading overtime setting:', e);
          return null;
        }),
        OrderService.getOnOrderSummary().catch((e) => {
          console.error('Error loading on-order summary:', e);
          return {};
        }),
        InventoryService.getWastePrices().catch((e) => {
          console.error('Error loading waste price settings:', e);
          return null;
        }),
      ]);
      setInventory(items);
      if (ot != null) setMaterialUsageOvertime(ot);
      setOnOrderSummary(summary || {});
      if (wastePrices != null) setWastePriceSettings(wastePrices);

      // Soft or force-refresh shared caches — never block the UI spinner.
      refreshReceiveOrders(refreshCaches);
      refreshAuditLogs(refreshCaches);

      const needsRecycleBackfill = items.some((i) => {
        const t = (i.type || '').toLowerCase();
        const isCustom = t === 'custom_paint' || t === 'custom_stain';
        const hasRecycle =
          i.recycle_date != null && String(i.recycle_date).trim() !== '';
        return isCustom && !hasRecycle;
      });
      if (needsRecycleBackfill && !recycleSyncInFlight.current) {
        recycleSyncInFlight.current = true;
        InventoryService.syncRecycleDatesFromAudit()
          .then(async (r) => {
            if (r?.success && (r.updated || 0) > 0) {
              const fresh = await InventoryService.getAllItems();
              setInventory(fresh);
            }
          })
          .catch((e) => console.error('Recycle date sync:', e))
          .finally(() => {
            recycleSyncInFlight.current = false;
          });
      }

      if (!jobHistorySyncInFlight.current) {
        jobHistorySyncInFlight.current = true;
        InventoryService.syncJobHistoryFromOrders()
          .then(async (r) => {
            if (r?.success && (r.updated || 0) > 0) {
              const nextSummary = await OrderService.getOnOrderSummary();
              setOnOrderSummary(nextSummary || {});
            }
          })
          .catch((e) => console.error('Job history sync:', e))
          .finally(() => {
            jobHistorySyncInFlight.current = false;
          });
      }
    } catch (error) {
      console.error('Error loading inventory:', error);
      const msg = String(error?.message || '');
      const looksOffline =
        /failed to fetch|network request failed|networkerror|load failed/i.test(
          msg,
        );
      Alert.alert(
        looksOffline ? 'Connection Error' : 'Error',
        looksOffline
          ? `Cannot connect to server at ${config.API_URL}. Please ensure the server is running.`
          : `Failed to load inventory: ${error.message}`,
      );
    } finally {
      setInventoryLoaded(true);
      if (showLoading) {
        setIsRefreshing(false);
      }
    }
  };

  const handleRefresh = async () => {
    setFormRefreshKey((k) => k + 1);
    setDataRefreshKey((k) => k + 1);
    await loadInventory(true, { refreshCaches: true });
  };

  const handleLogoPress = () => {
    if (isSales) {
      navigateTo('list');
    } else {
      navigateTo('home');
    }
    handleRefresh();
  };

  const handleScanNFC = async () => {
    // NFC scanning is disabled in the current UI; keep handler as a no-op.
    Alert.alert('Not Available', 'NFC scanning is currently disabled. Use QR codes instead.');
  };

  const handleScanQR = () => {
    navigateTo('qrscan');
  };

  const exitCheckInFlow = () => {
    setScannedItem(null);
    setCurrentScreen(previousScreen || 'home');
  };

  const handleAddManual = () => {
    if (!userName) {
      setCurrentScreen('login');
      return;
    }
    if (!isAdmin) {
      Alert.alert('Not Allowed', 'Only admin can add new inventory items.');
      return;
    }
    setCurrentScreen('add');
  };

  const handleScanResult = async (itemId) => {
    if (!itemId) {
      Alert.alert('Scan Failed', 'Could not read item ID.');
      setCurrentScreen('list');
      return;
    }

    const rawQuery = itemId.toString().trim();
    const rejectReason = getScanRejectReason(rawQuery);
    if (rejectReason) {
      const { title, message } = scanRejectMessage(rejectReason, rawQuery);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.alert(`${title}\n\n${message}`);
      } else {
        Alert.alert(title, message);
      }
      setCurrentScreen('list');
      return;
    }

    setScanLookupLoading(true);
    try {
      let item = null;
      try {
        // Exact ID / external_code only — never pad short codes or fuzzy-match
        item = await InventoryService.getItem(rawQuery);
      } catch (err) {
        console.warn('Item ID lookup failed, trying local exact match:', err?.message || err);
      }

      if (!item) {
        item = findExactInventoryScanMatch(inventory, rawQuery);
      }

      if (!item) {
        const title = 'Not in System';
        const msg =
          `No material found for "${rawQuery}".\n\n` +
          'Item codes must match exactly.';

        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.alert(`${title}\n\n${msg}`);
          setCurrentScreen('list');
        } else {
          showAlert(title, msg, [
            { text: 'OK', onPress: () => setCurrentScreen('list') },
          ]);
        }
        return;
      }

      setScannedItem(item);
      setCurrentScreen('checkinout');
    } finally {
      setScanLookupLoading(false);
    }
  };

  const handleCheckIn = async (quantity, options = {}) => {
    if (!scannedItem) return;
    await runWithLoading('Saving check-in...', async () => {
      const transactionId = createTransactionId();
      const extras = {
        transactionId,
        ...(options?.location != null && String(options.location).trim() !== ''
          ? { location: String(options.location).trim() }
          : {}),
      };
      const result = await InventoryService.updateQuantity(
        scannedItem.id,
        quantity,
        actorName,
        'check_in',
        extras,
      );
      if (result.success) {
        const stackNote = extras.location
          ? ` · ${stackToastLabel(extras.location)}`
          : '';
        showToast({
          title: 'Checked in',
          message: `${quantity} gal · ${scannedItem.name} → ${result.item?.quantity ?? '—'} gal${stackNote}`,
        });
        AuditService.log({
          type: 'check_in',
          user: actorName,
          itemId: scannedItem.id,
          quantity: quantity,
          newQuantity: result.item?.quantity,
          ...(extras.location && { location: extras.location }),
        });
        try {
          await loadInventory(false, { refreshCaches: true });
        } catch (refreshErr) {
          console.error('Post check-in refresh failed:', refreshErr);
        }
      } else if (result.networkError || isNetworkError(result.error)) {
        await enqueueQuantityAction({
          itemId: scannedItem.id,
          change: quantity,
          userName: actorName,
          actionType: 'check_in',
          transactionId,
          ...(options?.location && { location: options.location }),
        });
        showToast({
          type: 'info',
          title: 'Saved offline',
          message: `Check-in for "${scannedItem.name}" will sync when online.`,
        });
      } else {
        showAlert('Cannot check in', result.error || 'Failed to check in quantity.');
        return;
      }
      setScannedItem(null);
      const target = previousScreen || 'list';
      setCurrentScreen(target);
    });
  };

  const handleReceiveDelivery = async (orderId, quantity, options = {}) => {
    if (!scannedItem) return;
    await runWithLoading('Recording delivery...', async () => {
      const transactionId = createTransactionId();
      try {
        const receiveResult = await OrderService.receiveOrderLine(orderId, scannedItem.id, quantity);
        if (!receiveResult.success) {
          showAlert(
            'Cannot receive',
            receiveResult.error || 'Failed to record PO receive.',
          );
          return;
        }
        const extras = {
          transactionId,
          currentItem: scannedItem,
          orderId,
          ...(receiveResult.order?.po_number
            ? { poNumber: String(receiveResult.order.po_number).trim() }
            : {}),
          ...(options?.location != null &&
            String(options.location).trim() !== '' && {
              location: String(options.location).trim(),
            }),
        };
        const result = await InventoryService.updateQuantity(
          scannedItem.id,
          quantity,
          actorName,
          'receiving',
          extras,
        );
        if (result.success) {
          const stackNote = extras.location
            ? ` · ${stackToastLabel(extras.location)}`
            : '';
          showToast({
            title: 'Received',
            message: `${quantity} gal · ${scannedItem.name} → ${result.item?.quantity ?? '—'} gal${stackNote}`,
          });
          AuditService.log({
            type: 'receiving',
            user: actorName,
            itemId: scannedItem.id,
            quantity,
            newQuantity: result.item?.quantity,
            orderId,
            ...(extras.location && { location: extras.location }),
          });
          try {
            await loadInventory(false, { refreshCaches: true });
          } catch (refreshErr) {
            console.error('Post receive refresh failed:', refreshErr);
          }
        } else if (result.networkError || isNetworkError(result.error)) {
          await enqueueQuantityAction({
            itemId: scannedItem.id,
            change: quantity,
            userName: actorName,
            actionType: 'receiving',
            orderId,
            transactionId,
            ...(options?.location && { location: options.location }),
          });
          showToast({
            type: 'info',
            title: 'Saved offline',
            message: `Receiving for "${scannedItem.name}" will sync when online.`,
          });
        } else {
          showAlert(
            'Cannot receive',
            result.error || 'Failed to update inventory.',
          );
          return;
        }
      } catch (err) {
        if (isNetworkError(err)) {
          await enqueueQuantityAction({
            itemId: scannedItem.id,
            change: quantity,
            userName: actorName,
            actionType: 'receiving',
            orderId,
            transactionId,
            ...(options?.location && { location: options.location }),
          });
          showToast({
            type: 'info',
            title: 'Saved offline',
            message: `Receiving for "${scannedItem.name}" will sync when online.`,
          });
        } else {
          showAlert('Cannot receive', err?.message || 'Failed to record delivery.');
          return;
        }
      }
      setScannedItem(null);
      const target = previousScreen || 'home';
      setCurrentScreen(target);
    });
  };

  const handleCheckOut = async (quantity) => {
    if (!scannedItem) return;
    await runWithLoading('Saving check-out...', async () => {
      const transactionId = createTransactionId();
      const result = await InventoryService.updateQuantity(
        scannedItem.id,
        -quantity,
        actorName,
        'check_out',
        { transactionId },
      );
      if (result.success) {
        showToast({
          title: 'Checked out',
          message: `${quantity} gal · ${scannedItem.name} → ${result.item?.quantity ?? '—'} gal`,
        });
        AuditService.log({
          type: 'check_out',
          user: actorName,
          itemId: scannedItem.id,
          quantity: quantity,
          newQuantity: result.item?.quantity,
        });
        try {
          await loadInventory(false, { refreshCaches: true });
        } catch (refreshErr) {
          console.error('Post check-out refresh failed:', refreshErr);
        }
      } else if (result.networkError || isNetworkError(result.error)) {
        await enqueueQuantityAction({
          itemId: scannedItem.id,
          change: -quantity,
          userName: actorName,
          actionType: 'check_out',
          transactionId,
        });
        showToast({
          type: 'info',
          title: 'Saved offline',
          message: `Check-out for "${scannedItem.name}" will sync when online.`,
        });
      } else {
        const msg = result.error || 'Failed to check out quantity.';
        showAlert('Cannot check out', msg);
        showToast({
          type: 'error',
          title: 'Cannot check out',
          message: msg,
          duration: 5000,
        });
        return;
      }
      setScannedItem(null);
      const target = previousScreen || 'list';
      setCurrentScreen(target);
    });
  };

  const handleChangeLocation = async (newLocation) => {
    if (!scannedItem) return;
    const loc = String(newLocation || '').trim();
    if (!loc) {
      showAlert('Missing location', 'Choose a stack location (A–Z).');
      return;
    }
    await runWithLoading('Saving location...', async () => {
      try {
        const result = await InventoryService.updateItem(
          scannedItem.id,
          { location: loc, _actionType: 'location_change' },
          actorName,
        );
        if (result.success) {
          showToast({
            title: 'Location updated',
            message: `${scannedItem.name || scannedItem.id} → ${stackToastLabel(loc)}`,
          });
          await loadInventory(false, { refreshCaches: true });
        } else {
          const msg = result.error || 'Failed to update location.';
          showAlert('Cannot update location', msg);
          showToast({
            type: 'error',
            title: 'Cannot update location',
            message: msg,
            duration: 5000,
          });
          return;
        }
      } catch (err) {
        showAlert(
          'Error',
          err?.message || 'Failed to update location. Try again when online.',
        );
        return;
      }
      setScannedItem(null);
      const target = previousScreen || 'list';
      setCurrentScreen(target);
    });
  };

  const handleRecyclePaint = async (quantity) => {
    if (!scannedItem || !isAdmin) return;
    const t = String(scannedItem.type || '').toLowerCase();
    if (t !== 'custom_paint' && t !== 'custom_stain') return;
    await runWithLoading('Recording recycle...', async () => {
      const transactionId = createTransactionId();
      const result = await InventoryService.updateQuantity(
        scannedItem.id,
        -quantity,
        actorName,
        'recycled',
        { transactionId },
      );
      if (result.success) {
        showToast({
          title: 'Recycled',
          message: `${quantity} gal · ${scannedItem.name} → ${result.item?.quantity ?? '—'} gal`,
        });
        AuditService.log({
          type: 'recycled',
          user: actorName,
          itemId: scannedItem.id,
          quantity,
          newQuantity: result.item?.quantity,
        });
        try {
          await loadInventory(false, { refreshCaches: true });
        } catch (refreshErr) {
          console.error('Post recycle refresh failed:', refreshErr);
        }
      } else if (result.networkError || isNetworkError(result.error)) {
        await enqueueQuantityAction({
          itemId: scannedItem.id,
          change: -quantity,
          userName: actorName,
          actionType: 'recycled',
          transactionId,
        });
        showToast({
          type: 'info',
          title: 'Saved offline',
          message: `Recycle for "${scannedItem.name}" will sync when online.`,
        });
      } else {
        showAlert(
          'Cannot recycle',
          result.error || 'Failed to record recycle.',
        );
        return;
      }
      setScannedItem(null);
      const target = previousScreen || 'list';
      setCurrentScreen(target);
    });
  };

  const handleAddItem = async (item) => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can add new inventory items.');
      return;
    }
    await runWithLoading('Saving new item...', async () => {
      try {
        const result = await InventoryService.addItem({
          ...item,
          // Treat manual creation as an initial "last scanned" event so the UI isn't blank
          lastScanned: new Date().toISOString(),
          lastScannedBy: actorName,
          userName: actorName,
        });
        if (result.success) {
          setCurrentScreen('home');
          setPreviousScreen('home');
          showToast({ title: 'Saved', message: 'Item added successfully.' });
          AuditService.log({
            type: 'add_item',
            user: actorName,
            itemId: result.item?.id,
            name: result.item?.name,
            quantity: result.item?.quantity,
          });
          await loadInventory(false, { refreshCaches: true });
        } else {
          showAlert('Cannot add item', result.error || 'Failed to add item.');
        }
      } catch (err) {
        showAlert(
          'Cannot add item',
          err?.message || 'Failed to add item.',
        );
      }
    });
  };

  const handleWriteTag = async (itemId) => {
    if (!nfcStatus.isEnabled) {
      Alert.alert('NFC Disabled', 'Please enable NFC in your device settings.');
      return;
    }

    Alert.alert(
      'Write to Tag',
      'Hold your device near an NFC tag to write the item ID.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Write',
          onPress: async () => {
            const result = await NFCService.writeTag(itemId);
            if (result.success) {
              Alert.alert('Success', 'Item ID written to tag successfully.');
            } else {
              Alert.alert('Error', result.error || result.message || 'Failed to write to tag.');
            }
          },
        },
      ]
    );
  };

  const handleSaveItem = async (item) => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can make changes to inventory items.');
      return false;
    }

    const isExistingItem = !!selectedItem;
    const idForApi = String(item.id ?? selectedItem?.id ?? '').trim();

    let result;
    try {
    if (isExistingItem) {
      const prevQty = Number(selectedItem?.quantity);
      const nextQty = Number(item.quantity);
      const qtyChanged =
        Number.isFinite(prevQty) &&
        Number.isFinite(nextQty) &&
        prevQty !== nextQty;
      const updates = {
        name: item.name,
        quantity: item.quantity,
        location: item.location,
        userName: actorName,
        ...(qtyChanged && isAdminAccount(userName)
          ? {
              _actionType: 'qty_adjust',
              _quantityChange: nextQty - prevQty,
            }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(item, 'is_mixing') && {
          is_mixing: item.is_mixing,
        }),
        // Backward-compatible fallback: older servers might not persist is_mixing yet.
        ...(Object.prototype.hasOwnProperty.call(item, 'is_mixing') && {
          po_label_ap: item.is_mixing === false,
          po_label_mixing: item.is_mixing !== false,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'minQuantity') && {
          minQuantity: item.minQuantity,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'price') && { price: item.price }),
        ...(Object.prototype.hasOwnProperty.call(item, 'type') && { type: item.type }),
        ...(Object.prototype.hasOwnProperty.call(item, 'display_order') && {
          display_order: item.display_order,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'hex_color') && {
          hex_color: item.hex_color,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'lot_date') && {
          lot_date: item.lot_date,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'external_code') && {
          external_code: item.external_code,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'rex') && {
          rex: item.rex,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'unit_label') && {
          unit_label: item.unit_label,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'catalyst_percent') && {
          catalyst_percent: item.catalyst_percent,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'color_label') && {
          color_label: item.color_label,
        }),
        ...(Object.prototype.hasOwnProperty.call(item, 'hide_from_material_usage') && {
          hide_from_material_usage: !!item.hide_from_material_usage,
        }),
      };
      result = await InventoryService.updateItem(idForApi, updates, actorName);
    } else {
      result = await InventoryService.addItem({
        ...item,
        userName: actorName,
      });
    }
    } catch (err) {
      showAlert(
        'Cannot save item',
        err?.message || 'Failed to save item.',
      );
      return false;
    }
    
    if (result.success) {
      await loadInventory();
      setCurrentScreen(previousScreen);
      if (isExistingItem && idForApi) {
        try {
          const fresh = await InventoryService.getItem(idForApi);
          if (fresh) {
            setSelectedItem(fresh);
          } else if (result.item) {
            setSelectedItem(result.item);
          }
        } catch (e) {
          if (result.item) setSelectedItem(result.item);
        }
      } else if (result.item) {
        setSelectedItem(result.item);
      }
      showToast({ title: 'Saved', message: 'Item saved successfully.' });
      await AuditService.log({
        type: isExistingItem ? 'edit_item' : 'add_item',
        user: actorName,
        itemId: result.item?.id,
        name: result.item?.name,
        quantity: result.item?.quantity,
      });
      await refreshAuditLogs(true);
      return true;
    } else {
      showAlert('Cannot save item', result.error || 'Failed to save item.');
      return false;
    }
  };

  const performDelete = async (itemId) => {
    try {
      const result = await InventoryService.deleteItem(itemId, actorName);
      if (result && result.success) {
        setSelectedItem(null);
        await loadInventory();
        setCurrentScreen('home');
        showToast({ title: 'Deleted', message: 'Item deleted successfully.' });
        await AuditService.log({
          type: 'delete_item',
          user: actorName,
          itemId,
        });
        await refreshAuditLogs(true);
      } else {
        Alert.alert('Error', result?.error || 'Failed to delete item.');
      }
    } catch (err) {
      console.error('Delete item error:', err);
      Alert.alert('Error', err?.message || 'Failed to delete item.');
    }
  };

  const handleDeleteItem = async (itemId) => {
    if (!isAdmin) {
      Alert.alert('Not Allowed', 'Only admin can delete inventory.');
      return;
    }
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.confirm) {
      if (window.confirm('Are you sure you want to delete this item?')) {
        await performDelete(itemId);
      }
      return;
    }
    Alert.alert(
      'Delete Item',
      'Are you sure you want to delete this item?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => { performDelete(itemId); },
        },
      ]
    );
  };

  const handleSetMaterialUsageOvertime = async (enabled) => {
    if (!isAdmin) return;
    try {
      await MaterialUsageService.setOvertime(enabled);
      setMaterialUsageOvertime(enabled);
      Alert.alert('Saved', `Overtime is now ${enabled ? 'on' : 'off'} for Material Usage shift times.`);
    } catch (e) {
      Alert.alert('Error', e.message || 'Failed to save overtime setting.');
    }
  };

  const handleExportExcel = async () => {
    if (!isAdmin) {
      Alert.alert('Not Allowed', 'Only admin can export Excel files.');
      return;
    }
    try {
      const API_URL = config.API_URL;
      const url = `${API_URL}/api/export/excel`;
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.open) {
        window.open(url, '_blank');
        showToast({ title: 'Export', message: 'Excel file download started.' });
      } else {
        Alert.alert('Export Excel', `Please visit this URL to download:\n${url}`, [{ text: 'OK' }]);
      }
    } catch (error) {
      console.error('Error exporting Excel:', error);
      Alert.alert('Error', 'Failed to export Excel file.');
    }
  };

  const handleZeroCustomQuantities = async () => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can reset custom quantities.');
      return;
    }
    const ok = await confirmAction(
      'Zero custom quantities?',
      'This sets every custom paint and custom stain quantity to 0. Items are not deleted.',
      { confirmLabel: 'Zero all', destructive: true },
    );
    if (!ok) return;
    await runWithLoading('Zeroing custom quantities...', async () => {
      try {
        const result = await InventoryService.zeroCustomQuantities(actorName);
        if (result?.success === false) {
          showAlert('Error', result.error || 'Failed to zero custom quantities.');
          return;
        }
        await loadInventory(true, { refreshCaches: true });
        showToast({
          title: 'Custom quantities cleared',
          message: `${result?.updated ?? 0} item(s) set to 0 gal.`,
        });
      } catch (e) {
        showAlert('Error', e?.message || 'Failed to zero custom quantities.');
      }
    });
  };

  const handleZeroStaleCustomQuantities = async () => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can reset custom quantities.');
      return;
    }
    const ok = await confirmAction(
      'Zero idle custom quantities?',
      'Sets custom paint/stain quantities to 0 only for items with no check-in, check-out, receiving, or quantity change in the past 2 days. Items are not deleted.',
      { confirmLabel: 'Zero idle', destructive: true },
    );
    if (!ok) return;
    await runWithLoading('Zeroing idle custom quantities...', async () => {
      try {
        const result = await InventoryService.zeroStaleCustomQuantities(
          actorName,
          2,
        );
        if (result?.success === false) {
          showAlert(
            'Error',
            result.error || 'Failed to zero idle custom quantities.',
          );
          return;
        }
        await loadInventory(true, { refreshCaches: true });
        showToast({
          title: 'Idle custom quantities cleared',
          message: `${result?.updated ?? 0} item(s) set to 0 gal.`,
        });
      } catch (e) {
        showAlert(
          'Error',
          e?.message || 'Failed to zero idle custom quantities.',
        );
      }
    });
  };

  const handleFillMissingCustomHex = async () => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can fill color hex codes.');
      return;
    }
    if (hexBackfillRunningRef.current || hexBackfillJob?.status === 'running') {
      showToast({
        title: 'Already running',
        message: 'Hex lookup is in progress. Check the bar at the top.',
      });
      return;
    }
    const missing = (inventory || []).filter((item) => {
      const t = String(item?.type || '').toLowerCase();
      if (t !== 'custom_paint' && t !== 'custom_stain') return false;
      return !getValidHex(item?.hex_color);
    });
    if (missing.length === 0) {
      showToast({
        title: 'Nothing to fill',
        message: 'All custom colors already have a hex code.',
      });
      return;
    }
    const ok = await confirmAction(
      'Look up missing hex colors?',
      `Search the web for hex codes for ${missing.length} custom color${missing.length === 1 ? '' : 's'} that have a name but no hex. You can keep using the app while this runs.`,
      { confirmLabel: 'Start lookup' },
    );
    if (!ok) return;

    hexBackfillRunningRef.current = true;
    setHexBackfillJob({
      status: 'running',
      total: missing.length,
      done: 0,
      updated: 0,
      failed: 0,
      skipped: 0,
      current: '',
    });

    let updated = 0;
    let failed = 0;
    let skipped = 0;
    try {
      for (let i = 0; i < missing.length; i++) {
        const item = missing[i];
        const label =
          item.color_label || item.name || item.external_code || item.id || '';
        setHexBackfillJob((prev) =>
          prev
            ? {
                ...prev,
                done: i,
                current: String(label),
                updated,
                failed,
                skipped,
              }
            : prev,
        );
        const queries = buildColorLookupQueries(item);
        if (queries.length === 0) {
          skipped += 1;
          continue;
        }
        try {
          const hit = await lookupColorHex(queries);
          if (!hit?.hex) {
            failed += 1;
          } else {
            const result = await InventoryService.updateItem(
              item.id,
              { hex_color: hit.hex },
              actorName,
            );
            if (result?.success === false) {
              failed += 1;
            } else {
              updated += 1;
              setInventory((prev) =>
                (prev || []).map((row) =>
                  String(row.id) === String(item.id)
                    ? { ...row, hex_color: hit.hex }
                    : row,
                ),
              );
            }
          }
        } catch {
          failed += 1;
        }
        // Gentle pacing so public APIs stay happy.
        await new Promise((r) => setTimeout(r, 350));
      }
      setHexBackfillJob({
        status: 'done',
        total: missing.length,
        done: missing.length,
        updated,
        failed,
        skipped,
        current: '',
      });
      await loadInventory(false, { refreshCaches: true });
      const summary = `Updated ${updated} of ${missing.length}. ${failed} not found${skipped ? `, ${skipped} skipped` : ''}.`;
      showToast({
        title: 'Hex lookup complete',
        message: summary,
      });
      showAlert('Hex lookup complete', summary);
    } catch (e) {
      setHexBackfillJob({
        status: 'error',
        total: missing.length,
        done: updated + failed + skipped,
        updated,
        failed,
        skipped,
        current: '',
        message: e?.message || 'Lookup failed.',
      });
      showAlert('Hex lookup failed', e?.message || 'Could not finish lookup.');
    } finally {
      hexBackfillRunningRef.current = false;
    }
  };

  const handleExportMaterialUsageExcel = (fromDate, toDate) => {
    if (!isAdmin) return;
    const from = (fromDate || '').trim();
    const to = (toDate || '').trim();
    if (!from || !to) {
      showAlert('Required', 'Please select a month or year to export.');
      return;
    }
    const url = MaterialUsageService.getExportExcelUrl(from, to);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.open) {
      window.open(url, '_blank');
      showToast({
        title: 'Export',
        message: 'Material usage Excel download started.',
      });
    } else {
      Alert.alert('Export', `Open this URL to download:\n${url}`);
    }
  };

  const handleQuantityChange = async (itemId, change) => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can change inventory quantities.');
      return;
    }
    await runWithLoading('Updating quantity...', async () => {
      const result = await InventoryService.updateQuantity(itemId, change, actorName, 'qty_adjust');
      if (result.success) {
        await loadInventory();
        if (selectedItem && selectedItem.id === itemId) {
          setSelectedItem(result.item);
        }
        await AuditService.log({
          type: 'qty_adjust',
          user: actorName,
          itemId,
          delta: change,
        });
        await refreshAuditLogs(true);
      } else {
        showAlert(
          'Cannot update quantity',
          result.error || 'Failed to update quantity.',
        );
      }
    });
  };

  const handleChangeItemId = async (oldId, newId) => {
    if (!isAdmin) {
      showAlert('Not Allowed', 'Only admin can change paint IDs.');
      return { success: false, error: 'Not allowed' };
    }
    return await runWithLoading('Updating paint ID...', async () => {
      const result = await InventoryService.updateItemId(oldId, newId, actorName);
      if (result.success) {
        await loadInventory();
        if (selectedItem && selectedItem.id === oldId) {
          const updatedItem = await InventoryService.getItem(newId);
          if (updatedItem) {
            setSelectedItem(updatedItem);
          }
        }
        await AuditService.log({
          type: 'change_item_id',
          user: actorName,
          from: (oldId ?? '').toString(),
          to: result.itemId || newId,
        });
        await refreshAuditLogs(true);
        return result;
      } else {
        return result;
      }
    });
  };

  const renderScreen = (screen = currentScreen) => {
    if (!sessionReady) {
      return <SkeletonRows kind="card" count={2} style={{padding: 20}} label="Opening inventory" />;
    }
    if (!userName && screen !== 'login') {
      return <LoginScreen onLogin={handleLogin} isDarkMode={isDarkMode} onToggleDarkMode={toggleDarkMode} />;
    }

    switch (screen) {
      case 'login':
        return <LoginScreen onLogin={handleLogin} isDarkMode={isDarkMode} onToggleDarkMode={toggleDarkMode} />;
      case 'home':
        // Dashboard stays mounted separately for instant return visits.
        return null;
      case 'reports':
        if (!isAdmin) {
          return null;
        }
        return (
          <ReportsScreen
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo('home')}
          />
        );
      case 'overview':
        if (!isAdmin) {
          return null;
        }
        return (
          <OverviewScreen
            embeddedInShell={embeddedInShell}
            isAdmin={isAdmin}
            onBack={() => navigateTo('home')}
          />
        );
      case 'scan':
        return (
          <ScanScreen
            onScanResult={handleScanResult}
            onCancel={() => setCurrentScreen('home')}
          />
        );
      case 'qrscan':
        return (
          <QRScanScreen
            embeddedInShell={embeddedInShell}
            inventory={inventory}
            onScanResult={handleScanResult}
            onCancel={exitCheckInFlow}
          />
        );
      case 'checkinout':
        return (
          <CheckInOutScreen
            embeddedInShell={embeddedInShell}
            item={scannedItem}
            isAdmin={isAdmin}
            onCheckIn={handleCheckIn}
            onCheckOut={handleCheckOut}
            onRecyclePaint={handleRecyclePaint}
            onChangeLocation={handleChangeLocation}
            onCancel={exitCheckInFlow}
            onOrderSummary={onOrderSummary}
            onReceiveDelivery={handleReceiveDelivery}
            receiveOrdersList={receiveOrdersCache ?? []}
            receiveOrdersLoaded={receiveOrdersCache !== null}
            receiveOrdersLoading={receiveOrdersLoading}
            onRefreshReceiveOrders={refreshReceiveOrders}
          />
        );
      case 'add':
        return (
          <AddItemScreen
            inventory={inventory}
            onSave={handleAddItem}
            onCancel={() => navigateTo(embeddedInShell ? 'list' : 'home')}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo(embeddedInShell ? 'list' : 'home')}
          />
        );
      case 'detail':
        return (
          <ItemDetailScreen
            item={selectedItem}
            inventory={inventory}
            onSave={handleSaveItem}
            onDelete={handleDeleteItem}
            onChangeId={handleChangeItemId}
            onWriteTag={handleWriteTag}
            onQuantityChange={handleQuantityChange}
            onBack={() => setCurrentScreen(previousScreen)}
            isAdmin={isAdmin}
            onOrderSummary={onOrderSummary}
            embeddedInShell={embeddedInShell}
            sheet={detailAsSheet}
          />
        );
      case 'list':
        // Kept mounted separately so search, filters, and scroll survive item screens.
        return null;
      case 'itemHistory':
        return (
          <ItemTransactionHistoryScreen
            item={selectedItem}
            onBack={() =>
              setCurrentScreen(previousScreen === 'home' ? 'home' : 'list')
            }
            isAdmin={isAdmin}
          />
        );
      case 'inventoryKeepAlive':
        return (
          <InventoryListScreen
            inventoryLoaded={inventoryLoaded}
            active={baseScreen === 'list'}
            embeddedInShell={shouldUseShell('list')}
            onRefresh={handleRefresh}
            isRefreshing={isRefreshing}
            inventory={inventory}
            minQuantity={30}
            isAdmin={isAdmin}
            isSales={isSales}
            onOrderSummary={onOrderSummary}
            onRefreshOnOrderSummary={async () => {
              try {
                const summary = await OrderService.getOnOrderSummary();
                setOnOrderSummary(summary || {});
              } catch (e) {
                console.error("Error refreshing on-order summary:", e);
              }
            }}
            receiveOrdersList={receiveOrdersCache ?? []}
            receiveOrdersLoaded={receiveOrdersCache !== null}
            receiveOrdersLoading={receiveOrdersLoading}
            onRefreshReceiveOrders={refreshReceiveOrders}
            onReceivePoCompleted={() => {
              // Inventory already refreshed by onRefresh; only warm caches.
              refreshReceiveOrders(true);
              refreshAuditLogs(true);
            }}
            recycleDueFilter={recycleDueFilter}
            onClearRecycleDueFilter={() => setRecycleDueFilter(false)}
            initialStockFilter={lowStockFilter ? 'lowStock' : null}
            onClearStockFilter={() => setLowStockFilter(false)}
            auditLogs={auditLogsCache ?? []}
            auditLogsLoaded={auditLogsCache !== null}
            initialViewMode={inventoryViewState.viewMode}
            initialBookFilter={inventoryViewState.bookFilter}
            initialScrollOffset={inventoryViewState.scrollOffset}
            onViewStateChange={(state) => setInventoryViewState(state)}
            onItemSelect={(item) => {
              if (isSales) return;
              setPreviousScreen('list');
              setSelectedItem(item);
              if (isAdmin) {
                setShowAdminItemDialog(true);
              } else {
                setCurrentScreen('itemHistory');
              }
            }}
            onViewItemHistory={(item) => {
              if (isSales) return;
              setPreviousScreen('list');
              setSelectedItem(item);
              setCurrentScreen('itemHistory');
            }}
            onEditItem={(item) => {
              setPreviousScreen('list');
              setSelectedItem(item);
              setCurrentScreen('detail');
            }}
            onScanCode={
              isSales
                ? undefined
                : (code) => {
                    setPreviousScreen('list');
                    handleScanResult(code);
                  }
            }
            actorName={actorName}
            onBack={() => navigateTo('home')}
          />
        );
      case 'orders':
        return (
          <UpcomingOrdersScreen
            embeddedInShell={embeddedInShell}
            onBack={() => {
              setOrdersInitialFilter(null);
              navigateTo(embeddedInShell ? 'home' : previousScreen || 'home');
            }}
            inventory={inventory}
            userName={actorName}
            orders={receiveOrdersCache ?? []}
            ordersLoaded={receiveOrdersCache !== null}
            ordersLoading={receiveOrdersLoading}
            onRefreshOrders={() => refreshReceiveOrders(true)}
            onOrdersChanged={async () => {
              await refreshReceiveOrders(true);
              try {
                const summary = await OrderService.getOnOrderSummary();
                setOnOrderSummary(summary || {});
              } catch (e) {
                console.error('Error refreshing on-order summary:', e);
              }
            }}
            initialFilter={ordersInitialFilter}
          />
        );
      case 'placeOrder':
        return (
          <PlaceOrderScreen
            inventoryLoaded={inventoryLoaded}
            initialSearch={orderSearch}
            inventory={inventory}
            userName={actorName}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo('home')}
            onOrderCreated={() => {
              loadInventory();
              refreshReceiveOrders(true);
              refreshAuditLogs(true);
            }}
          />
        );
      case 'stockPlanning':
        if (!isAdmin) {
          return null;
        }
        return (
          <StockPlanningScreen
            inventory={inventory}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo('home')}
            onOpenPlaceOrder={() => navigateTo('placeOrder')}
          />
        );
      case 'stainFormulas':
        // Kept mounted separately so the list loads once.
        return null;
      case 'finishing':
      case 'stainSamples':
        return isSales ? null : (
          <FinishingScreen key={currentScreen} samples={currentScreen === 'stainSamples'} refreshKey={dataRefreshKey}
            onFormula={(formulaFocusId) => navigateTo('stainFormulas', { formulaFocusId })} />
        );
      case 'jobSearch':
        if (isSales) return null;
        return (
          <JobSearchScreen
            userName={actorName}
            isAdmin={isAdmin}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo('home')}
            onOpenFormula={(formulaId) =>
              navigateTo('stainFormulas', { formulaFocusId: formulaId })
            }
          />
        );
      case 'dataSheets':
        return (
          <DataSheetsScreen
            isAdmin={isAdmin}
            inventory={inventory}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo(isSales ? 'list' : 'home')}
          />
        );
      case 'messages':
        if (!isAdmin) {
          return null;
        }
        return (
          <MessagesScreen
            userName={actorName}
            embeddedInShell={embeddedInShell}
            onBack={() => navigateTo('home')}
          />
        );
      case 'materialUsage':
        // Kept mounted separately for instant navigation.
        return null;
      case 'wasteTracking':
        return (
          <WasteTrackingScreen
            userName={actorName}
            isAdmin={isAdmin}
            inventory={inventory}
            wastePriceSettings={wastePriceSettings}
            embeddedInShell={embeddedInShell}
            formRefreshKey={formRefreshKey}
            onBack={() => navigateTo('home')}
          />
        );
      case 'lineup':
        return (
          <LineupScreen
            userName={actorName}
            inventory={inventory}
            isAdmin={isAdmin}
            embeddedInShell={embeddedInShell}
            formRefreshKey={formRefreshKey}
            onBack={() => navigateTo('home')}
          />
        );
      case 'settings':
        return (
          <SettingsScreen
            embeddedInShell={embeddedInShell}
            onBack={() =>
              navigateTo(
                isSales ? 'list' : embeddedInShell ? 'home' : previousScreen || 'home',
              )
            }
            userName={actorName}
            isDarkMode={isDarkMode}
            onToggleDarkMode={toggleDarkMode}
            onSwitchUser={handleSwitchUser}
            isAdmin={isAdmin}
            materialUsageOvertime={materialUsageOvertime}
            onSetMaterialUsageOvertime={handleSetMaterialUsageOvertime}
            onExportExcel={handleExportExcel}
            onExportMaterialUsageExcel={handleExportMaterialUsageExcel}
            onZeroCustomQuantities={handleZeroCustomQuantities}
            onZeroStaleCustomQuantities={handleZeroStaleCustomQuantities}
            onFillMissingCustomHex={handleFillMissingCustomHex}
            hexBackfillRunning={hexBackfillJob?.status === 'running'}
          />
        );
      default:
        return null;
    }
  };

  // Phone: item details is a full-page bottom sheet over the screen it came from.
  const detailAsSheet =
    currentScreen === 'detail' &&
    !!userName &&
    embeddedInShell &&
    !showPersistentSidebar;
  const baseScreen = detailAsSheet
    ? previousScreen && previousScreen !== 'detail'
      ? previousScreen
      : 'list'
    : currentScreen;
  const isHomeScreen = baseScreen === 'home';
  const isMaterialUsageScreen = baseScreen === 'materialUsage';
  const isFormulasScreen = baseScreen === 'stainFormulas';
  const isInventoryScreen = baseScreen === 'list';
  const dashboardKeepAlive =
    userName && embeddedInShell && !isSales ? (
      <KeepAlivePane active={isHomeScreen}>
        <DashboardScreen
          active={currentScreen === 'home'}
          canAlert={!whatsNewVisible && !updateRequired && !showAdminItemDialog && !navDrawerOpen && !lineupAlert}
          onSchedule={() => navigateTo('finishing')}
          onScheduleOrder={(orderSearch) => navigateTo('placeOrder', { orderSearch })}
          inventory={inventory}
          inventoryLoaded={inventoryLoaded}
          minQuantity={30}
          auditLogs={auditLogsCache ?? []}
          auditLogsLoaded={auditLogsCache !== null}
          materialUsageLogs={materialUsageLogsCache}
          materialUsageOvertime={materialUsageOvertime}
          dataRefreshKey={dataRefreshKey}
          onRefresh={handleRefresh}
          isRefreshing={isRefreshing}
          showTransactionTable={true}
          isAdmin={isAdmin}
          userName={userName}
          embeddedInShell={embeddedInShell}
          showCheckInOutNav={showCheckInOutNav}
          onOpenRecycleDue={() => {
            setRecycleDueFilter(true);
            navigateTo('list');
          }}
          onOpenInventory={() => navigateTo('list')}
          onOpenMaterialUsage={() => navigateTo('materialUsage')}
          onOpenWasteTracking={() => navigateTo('wasteTracking')}
          onOpenLineup={() => navigateTo('lineup')}
          onOpenCheckInOut={() => navigateTo('qrscan')}
          onOpenOverview={isAdmin ? () => navigateTo('overview') : undefined}
          orders={receiveOrdersCache ?? []}
          onItemSelect={
            isAdmin
              ? (item) => {
                  setPreviousScreen('home');
                  setSelectedItem(item);
                  setShowAdminItemDialog(true);
                }
              : undefined
          }
        />
      </KeepAlivePane>
    ) : null;

  const materialUsageKeepAlive =
    userName && materialUsageVisited ? (
      <KeepAlivePane active={isMaterialUsageScreen}>
        <MaterialUsageScreen
          inventory={inventory}
          userName={actorName}
          isAdmin={isAdmin}
          materialUsageOvertime={materialUsageOvertime}
          auditLogs={auditLogsCache ?? []}
          embeddedInShell
          formRefreshKey={formRefreshKey}
          onBack={() => navigateTo('home')}
          onUsageDataChanged={() => {
            refreshAuditLogs(true);
          }}
        />
      </KeepAlivePane>
    ) : null;

  const formulasKeepAlive =
    userName && formulasVisited && !isSales ? (
      <KeepAlivePane active={isFormulasScreen} fade={false}>
        <StainFormulasScreen
          userName={actorName}
          isAdmin={isAdmin}
          embeddedInShell
          formRefreshKey={formRefreshKey}
          initialFormulaId={formulaFocusId}
          onBack={() => navigateTo('home')}
        />
      </KeepAlivePane>
    ) : null;

  const inventoryKeepAlive =
    userName && (inventoryVisited || isInventoryScreen) ? (
      <KeepAlivePane active={isInventoryScreen} fade={false}>
        {renderScreen('inventoryKeepAlive')}
      </KeepAlivePane>
    ) : null;

  const mainContent = (
    <View style={styles.mainStack}>
      {dashboardKeepAlive}
      {materialUsageKeepAlive}
      {formulasKeepAlive}
      {inventoryKeepAlive}
      {(!isHomeScreen || !dashboardKeepAlive) &&
      (!isMaterialUsageScreen || !materialUsageKeepAlive) &&
      (!isFormulasScreen || !formulasKeepAlive) &&
      (!isInventoryScreen || !inventoryKeepAlive) ? (
        <ScreenTransition
          screenKey={`${userName ? 'in' : 'out'}:${baseScreen}`}
        >
          {renderScreen(baseScreen)}
        </ScreenTransition>
      ) : null}
      {detailAsSheet ? renderScreen('detail') : null}
    </View>
  );
  const shellWrapped =
    embeddedInShell && userName ? (
      <AppShell
        isNarrowDesktop={isNarrowDesktop}
        showPersistentSidebar={showPersistentSidebar}
        title={getScreenTitle(currentScreen)}
        currentScreen={currentScreen}
        onNavigate={navigateTo}
        isSales={isSales}
        userName={userName}
        drawerOpen={navDrawerOpen}
        onOpenDrawer={() => setNavDrawerOpen(true)}
        onCloseDrawer={() => setNavDrawerOpen(false)}
        onLogoPress={handleLogoPress}
        onRefresh={handleRefresh}
        isRefreshing={isRefreshing}
        disablePullToRefresh={
          currentScreen === 'settings' ||
          currentScreen === 'checkinout' ||
          currentScreen === 'add' ||
          // Inventory mobile/native list has its own pull-to-refresh.
          (currentScreen === 'list' && !isWebDesktop)
        }
        lockMainScroll={currentScreen === 'settings' && isWebDesktop}
        statusBanner={
          isAdmin && sampleAlerts.length && currentScreen !== 'stainSamples' ? (
            <TouchableOpacity accessibilityRole="button"
              style={{ backgroundColor: '#FFE7AC', padding: 12 }}
              onPress={() => navigateTo('stainSamples')}>
              <Text style={{ color: '#462F08', fontWeight: '700', textAlign: 'center' }}>
                Day 0 · Make stain samples for {sampleAlerts.join(', ')}  ›
              </Text>
            </TouchableOpacity>
          ) : hexBackfillJob ? (
            <HexBackfillBanner
              job={hexBackfillJob}
              onDismiss={() => setHexBackfillJob(null)}
            />
          ) : null
        }
        topBarExtras={
          currentScreen === 'list' && isWebDesktop ? (
            <>
              {inventoryViewState.viewMode === 'colorBook' ? (
                <AppButton
                  mode={
                    inventoryViewState.bookFilter === 'standard'
                      ? 'outlined'
                      : 'contained'
                  }
                  compact
                  onPress={() =>
                    setInventoryViewState((s) => ({
                      ...s,
                      bookFilter:
                        s.bookFilter === 'standard' ? 'custom' : 'standard',
                    }))
                  }
                >
                  {inventoryViewState.bookFilter === 'standard'
                    ? 'Custom'
                    : 'Stock'}
                </AppButton>
              ) : null}
              <AppButton
                mode={
                  inventoryViewState.viewMode === 'colorBook'
                    ? 'contained'
                    : 'outlined'
                }
                compact
                icon="palette-outline"
                onPress={() =>
                  setInventoryViewState((s) => ({
                    ...s,
                    viewMode:
                      s.viewMode === 'colorBook' ? 'inventory' : 'colorBook',
                  }))
                }
              >
                {inventoryViewState.viewMode === 'colorBook'
                  ? 'Inventory'
                  : 'Color Book'}
              </AppButton>
            </>
          ) : null
        }
        onOpenSettings={() => navigateTo('settings')}
        onSignOut={handleSwitchUser}
        onFeedback={() => promptFeedback({ userName: actorName })}
        isAdmin={isAdminUser}
        previewStandardView={previewStandardView}
        onTogglePreviewStandardView={() => {
          setPreviewStandardView((v) => {
            const next = !v;
            showToast({
              title: next ? 'Standard user view' : 'Admin view',
              message: next
                ? 'UI now matches a standard user. Your account is still admin.'
                : 'Admin features restored.',
            });
            return next;
          });
        }}
        notifications={
          isSales ? null : (
          <NotificationsBell
            inventory={inventory}
            inventoryLoaded={inventoryLoaded}
            minQuantity={30}
            isAdmin={isAdmin}
            userName={userName}
            onOpenRecycleDue={() => {
              setRecycleDueFilter(true);
              navigateTo('list');
            }}
            onOpenBackOrders={
              isAdmin
                ? () =>
                    navigateTo('orders', {
                      ordersInitialFilter: 'back_orders',
                    })
                : undefined
            }
            onOpenLateOrders={
              isAdmin
                ? () =>
                    navigateTo('orders', {
                      ordersInitialFilter: 'late_orders',
                    })
                : undefined
            }
            onOpenLowStock={() => {
              setLowStockFilter(true);
              navigateTo('list');
            }}
            onOpenWasteTracking={() => navigateTo('wasteTracking')}
            onOpenMessages={
              isAdmin ? () => navigateTo('messages') : undefined
            }
            pendingFeedbackCount={pendingFeedbackCount}
            userMessageCount={userMessageCount}
          />
          )
        }
        sidebar={
          <AppSidebar
            currentScreen={currentScreen}
            ordersInitialFilter={ordersInitialFilter}
            isAdmin={isAdmin}
            isSales={isSales}
            inDrawer={!showPersistentSidebar}
            onNavigate={navigateTo}
            pendingFeedbackCount={pendingFeedbackCount}
            onAddManual={
              isAdmin
                ? () => {
                    setPreviousScreen('home');
                    navigateTo('add');
                  }
                : undefined
            }
            showCheckInOutNav={showCheckInOutNav && !isSales}
            onLogoPress={handleLogoPress}
          />
        }
      >
        {mainContent}
      </AppShell>
    ) : (
      mainContent
    );

  return (
    <KeyboardProvider preload={false}>
    <PaperProvider theme={paperTheme}>
      <KeyboardScreen liftOnWeb={!(embeddedInShell && userName)}>
      <View
        {...idleTouchCaptureProps}
        style={[styles.container, isWeb && styles.containerWeb, { backgroundColor: paperTheme.colors.background }]}
      >
        <StatusBar style="auto" />
        {shellWrapped}
        <FadeOverlay visible={isActionLoading} style={styles.loadingOverlay}>
          <View style={styles.loadingCard}>
            <ActivityIndicator size="large" color={paperTheme.colors.primary} />
            {!!actionLoadingMessage && (
              <Text style={styles.loadingText}>{actionLoadingMessage}</Text>
            )}
          </View>
        </FadeOverlay>
        <FadeOverlay visible={scanLookupLoading} style={styles.loadingOverlay}>
          <View style={styles.loadingCard}>
            <ActivityIndicator size="large" color={paperTheme.colors.primary} />
            <Text style={styles.loadingText}>Looking up material…</Text>
          </View>
        </FadeOverlay>
        <ToastHost />
        <ConfirmHost />
        <FeedbackHost />
        <UserMessageHost
          userName={userName}
          paused={updateRequired}
          onCountChange={setUserMessageCount}
        />
        <UpdateRequiredModal
          visible={updateRequired}
          blocking
          build={updateBuild}
          changes={updateChanges}
        />
        <UpdateRequiredModal
          visible={whatsNewVisible && !updateRequired}
          blocking={false}
          build={updateBuild}
          changes={updateChanges}
          onDismiss={() => setWhatsNewVisible(false)}
        />
        <AppSheet
          visible={!!lineupAlert}
          onDismiss={() => dismissLineupAlert(false)}
          title="New lineup posted"
          footer={
            <>
              <AppButton mode="contained" onPress={() => dismissLineupAlert(true)}>
                View lineup
              </AppButton>
              <AppButton mode="outlined" onPress={() => dismissLineupAlert(false)}>
                Dismiss
              </AppButton>
            </>
          }
        >
          <Text style={{ color: paperTheme.colors.onSurfaceVariant }}>
            View lineup to see what is coming up on the line
            {lineupAlert?.color_name
              ? ` (${lineupAlert.color_name}${
                  lineupAlert.job_name ? ` · ${lineupAlert.job_name}` : ""
                })`
              : ""}
            .
          </Text>
        </AppSheet>
        <AppSheet
          visible={showAdminItemDialog}
          onDismiss={() => setShowAdminItemDialog(false)}
          title={selectedItem?.name || selectedItem?.id || "Item"}
          footer={
            <>
              <AppButton
                mode="contained"
                onPress={() => {
                  setShowAdminItemDialog(false);
                  setCurrentScreen("itemHistory");
                }}
              >
                Transaction history
              </AppButton>
              <AppButton
                mode="contained"
                onPress={() => {
                  setShowAdminItemDialog(false);
                  setCurrentScreen("detail");
                }}
              >
                Edit item details
              </AppButton>
              <AppButton
                mode="outlined"
                onPress={() => setShowAdminItemDialog(false)}
              >
                Cancel
              </AppButton>
            </>
          }
        >
          <Text style={{ color: paperTheme.colors.onSurfaceVariant }}>
            View transaction history or edit item details?
          </Text>
        </AppSheet>
      </View>
      </KeyboardScreen>
    </PaperProvider>
    </KeyboardProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    paddingTop: 8,
  },
  mainStack: {
    flex: 1,
    width: '100%',
  },
  dashboardKeepAliveVisible: {
    flex: 1,
    width: '100%',
  },
  dashboardKeepAliveHidden: {
    display: 'none',
  },
  containerWeb: {
    width: '100%',
    height: '100%',
    maxHeight: '100%',
    overflow: 'hidden',
  },
  webContainer: {
    flex: 1,
    flexDirection: 'row',
    maxWidth: 1600,
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 20,
  },
  webSidebar: {
    width: 350,
    minWidth: 350,
    borderRightWidth: 1,
    borderRightColor: '#e0e0e0',
    paddingRight: 16,
  },
  webSidebarNarrow: {
    width: undefined,
    minWidth: 0,
    flex: 0.6,
  },
  webMain: {
    flex: 1,
    paddingLeft: 20,
    ...(Platform.OS === 'web'
      ? {
          overflowY: 'auto',
          overflowX: 'hidden',
        }
      : {
          overflow: 'hidden',
        }),
  },
  webMainNarrow: {
    flex: 0.4,
  },
  loadingOverlay: {
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingCard: {
    paddingVertical: 24,
    paddingHorizontal: 32,
    borderRadius: 12,
    backgroundColor: colors.dark.elevated,
    opacity: 0.95,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 16,
    textAlign: 'center',
  },
  adminDialogOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  adminDialogCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 12,
    padding: 24,
    elevation: 4,
  },
  adminDialogTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 8,
  },
  adminDialogMessage: {
    fontSize: 15,
    marginBottom: 20,
  },
  adminDialogButtons: {
    gap: 12,
  },
  adminDialogButton: {
    marginBottom: 8,
  },
});

