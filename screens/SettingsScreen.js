import SkeletonBlock, { SkeletonRows } from "../components/SkeletonBlock";
import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  Platform,
  useWindowDimensions,
  Alert,
  Pressable,
} from "react-native";
import {
  Text,
  Switch,
  Divider,
  useTheme,
  TextInput,
  ActivityIndicator,
  SegmentedButtons,
  Menu,
  Icon,
} from "react-native-paper";
import AppButton from "../components/ui/AppButton";
import PageHeader from "../components/PageHeader";
import version from "../version";
import { DESKTOP_BREAKPOINT } from "../utils/layout";
import InventoryService from "../services/inventoryService";
import UserService from "../services/userService";
import MaterialUsageService from "../services/materialUsageService";
import { promptFeedback } from "../utils/feedback";
import LoginHistoryModal from "../components/LoginHistoryModal";
import { displayUserName } from "../utils/displayUserName";
import OutlinedSearchInput from "../components/OutlinedSearchInput";
import { AppSurface, AppText } from "../components/ui";
import { colors, space, radius } from "../theme/tokens";
import showToast from "../utils/showToast";
import confirmAction from "../utils/confirmAction";
import SendUserMessageDialog from "../components/SendUserMessageDialog";
import SafetyDocsPanel from "../components/SafetyDocsPanel";
import { getActionColor } from "../utils/actionColors";
import { WASTE_MATERIALS } from "../utils/wasteDrumConversion";
import { WASTE_PRICE_UI_PLACEHOLDERS } from "../utils/pricing";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const PANEL = {
  root: { title: "Settings", parent: null },
  appearance: { title: "Appearance", parent: "root" },
  account: { title: "Account", parent: "root" },
  admin: { title: "Admin", parent: "root" },
  "admin-users": { title: "Users", parent: "admin" },
  "admin-user-activity": { title: "User activity", parent: "admin-users" },
  "admin-export": { title: "Export", parent: "admin" },
  "admin-overtime": { title: "Overtime", parent: "admin" },
  "admin-zeros": { title: "Zero quantities", parent: "admin" },
  "admin-hex": { title: "Color hex lookup", parent: "admin" },
  "admin-codes": { title: "External codes", parent: "admin" },
  "admin-waste-prices": { title: "Waste tracking rates", parent: "admin" },
  "admin-docs": { title: "Safety sheets", parent: "admin" },
};

function formatGal(n) {
  const v = Number(n) || 0;
  return `${v.toFixed(2)} gal`;
}

function formatMonthLabel(ym, totalGal) {
  const [y, m] = String(ym || "").split("-");
  const monthIdx = Math.max(0, (parseInt(m, 10) || 1) - 1);
  const name = MONTH_NAMES[monthIdx] || ym;
  return `${name} ${y} · ${formatGal(totalGal)}`;
}

function formatYearLabel(year, totalGal) {
  return `${year} · ${formatGal(totalGal)}`;
}

/** Inclusive YYYY-MM-DD range for a calendar month key (YYYY-MM). */
function rangeForMonth(ym) {
  const [ys, ms] = String(ym || "").split("-");
  const y = parseInt(ys, 10);
  const m = parseInt(ms, 10);
  if (!y || !m || m < 1 || m > 12) return null;
  const last = new Date(y, m, 0).getDate();
  return {
    from: `${ys}-${ms}-01`,
    to: `${ys}-${ms}-${String(last).padStart(2, "0")}`,
  };
}

/** Inclusive YYYY-MM-DD range for a calendar year. */
function rangeForYear(year) {
  const y = String(year || "").trim();
  if (!/^\d{4}$/.test(y)) return null;
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

function SettingsMenuRow({
  icon,
  title,
  description,
  onPress,
  danger = false,
  selected = false,
  showChevron = true,
  compact = false,
}) {
  const theme = useTheme();
  const titleColor = danger
    ? theme.colors.error
    : selected
      ? theme.colors.primary
      : theme.colors.onSurface;
  const iconColor = danger
    ? theme.colors.error
    : selected
      ? theme.colors.primary
      : theme.colors.onSurfaceVariant;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuRow,
        compact && styles.menuRowCompact,
        selected && {
          backgroundColor: theme.dark
            ? "rgba(255,255,255,0.1)"
            : "rgba(0,0,0,0.06)",
        },
        pressed &&
          !selected && {
            backgroundColor: theme.dark
              ? "rgba(255,255,255,0.06)"
              : "rgba(0,0,0,0.04)",
          },
      ]}
    >
      {icon ? (
        <Icon source={icon} size={compact ? 20 : 22} color={iconColor} />
      ) : (
        <View style={styles.menuIconSpacer} />
      )}
      <View style={styles.menuRowText}>
        <AppText variant="bodyStrong" style={{ color: titleColor }}>
          {title}
        </AppText>
        {description ? (
          <AppText
            variant="caption"
            tone="muted"
            style={styles.menuRowDescription}
          >
            {description}
          </AppText>
        ) : null}
      </View>
      {showChevron ? (
        <Icon
          source="chevron-right"
          size={22}
          color={theme.colors.onSurfaceVariant}
        />
      ) : null}
    </Pressable>
  );
}

export default function SettingsScreen({
  onBack,
  userName,
  isDarkMode,
  onToggleDarkMode,
  onSwitchUser,
  isAdmin,
  materialUsageOvertime = false,
  onSetMaterialUsageOvertime,
  onExportExcel,
  onExportMaterialUsageExcel,
  onZeroCustomQuantities,
  onZeroStaleCustomQuantities,
  onFillMissingCustomHex,
  hexBackfillRunning = false,
  embeddedInShell = false,
}) {
  const theme = useTheme();
  const isWeb = Platform.OS === "web";
  const { width } = useWindowDimensions();
  const isDesktop = isWeb && width >= DESKTOP_BREAKPOINT;
  const [panel, setPanel] = useState("root");
  const [exportTab, setExportTab] = useState("month");
  const [exportMonths, setExportMonths] = useState([]);
  const [exportYears, setExportYears] = useState([]);
  const [exportPeriodsLoading, setExportPeriodsLoading] = useState(false);
  const [selectedMonthKey, setSelectedMonthKey] = useState("");
  const [selectedYearKey, setSelectedYearKey] = useState("");
  const [monthMenuOpen, setMonthMenuOpen] = useState(false);
  const [yearMenuOpen, setYearMenuOpen] = useState(false);
  const [paintSuffix, setPaintSuffix] = useState("");
  const [savingSuffix, setSavingSuffix] = useState(false);
  const [wastePriceInputs, setWastePriceInputs] = useState({
    paint: "",
    clear_toner: "",
    primer: "",
    acetone: "",
  });
  const [savingWastePrices, setSavingWastePrices] = useState(false);
  const [wastePricesPanelLoading, setWastePricesPanelLoading] = useState(false);
  const [loginHistoryOpen, setLoginHistoryOpen] = useState(false);
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [newUserName, setNewUserName] = useState("");
  const [newUserRole, setNewUserRole] = useState("user");
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const [editRoleUser, setEditRoleUser] = useState(null);
  const [creatingUser, setCreatingUser] = useState(false);
  const [activityUser, setActivityUser] = useState(null);
  const [activityRange, setActivityRange] = useState("week");
  const [activityQuery, setActivityQuery] = useState("");
  const [activityDebouncedQ, setActivityDebouncedQ] = useState("");
  const [activityRows, setActivityRows] = useState([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityCount, setActivityCount] = useState(0);
  const [messageUser, setMessageUser] = useState(null);

  // Desktop uses a persistent sidebar; land on a content panel (not a hub).
  useEffect(() => {
    if (!isDesktop) return;
    if (panel === "root" || panel === "admin") {
      setPanel("appearance");
    }
  }, [isDesktop, panel]);

  const panelMeta = PANEL[panel] || PANEL.root;
  const panelTitle =
    panel === "admin-user-activity" && activityUser
      ? `${activityUser}`
      : panelMeta.title;

  const goBackPanel = useCallback(() => {
    const parent = (PANEL[panel] || PANEL.root).parent;
    if (panel === "admin-user-activity") {
      setActivityUser(null);
      setActivityRows([]);
      setActivityQuery("");
      setActivityDebouncedQ("");
    }
    if (parent) {
      setPanel(parent);
      return;
    }
    onBack?.();
  }, [panel, onBack]);

  const openUserActivity = useCallback((userName) => {
    const name = String(userName || "").trim();
    if (!name) return;
    setActivityUser(name);
    setActivityRange("week");
    setActivityQuery("");
    setActivityDebouncedQ("");
    setPanel("admin-user-activity");
  }, []);

  const loadUserActivity = useCallback(async () => {
    if (!isAdmin || !activityUser) return;
    setActivityLoading(true);
    try {
      const data = await UserService.getActivity(activityUser, {
        range: activityRange,
        q: activityDebouncedQ,
        limit: 500,
      });
      setActivityRows(Array.isArray(data?.activities) ? data.activities : []);
      setActivityCount(Number(data?.count) || 0);
    } catch (e) {
      console.error("Load user activity error:", e);
      setActivityRows([]);
      setActivityCount(0);
      showToast({
        type: "error",
        title: "Could not load activity",
        message: e?.message || "Try again.",
      });
    } finally {
      setActivityLoading(false);
    }
  }, [isAdmin, activityUser, activityRange, activityDebouncedQ]);

  const loadUsers = async () => {
    if (!isAdmin) return;
    setUsersLoading(true);
    try {
      const list = await UserService.list();
      setUsers(Array.isArray(list) ? list : []);
    } catch (e) {
      console.error("Load users error:", e);
    } finally {
      setUsersLoading(false);
    }
  };

  const loadExportPeriods = async () => {
    if (!isAdmin) return;
    setExportPeriodsLoading(true);
    try {
      let months = [];
      let years = [];
      try {
        const data = await MaterialUsageService.getExportPeriods();
        months = Array.isArray(data?.months) ? data.months : [];
        years = Array.isArray(data?.years) ? data.years : [];
      } catch (apiErr) {
        console.warn(
          "export-periods API unavailable, falling back to usage list:",
          apiErr?.message || apiErr,
        );
        const rows = await MaterialUsageService.list(null, 2000, {
          excludeAdmin: true,
        });
        const monthMap = new Map();
        const yearMap = new Map();
        for (const row of rows || []) {
          const d = String(row.entry_date || "").trim();
          if (!/^\d{4}-\d{2}-\d{2}/.test(d)) continue;
          const mk = d.slice(0, 7);
          const yk = d.slice(0, 4);
          const gal = Number(row.qty_gallons) || 0;
          const m = monthMap.get(mk) || { key: mk, entryCount: 0, totalGal: 0 };
          m.entryCount += 1;
          m.totalGal += gal;
          monthMap.set(mk, m);
          const y = yearMap.get(yk) || { key: yk, entryCount: 0, totalGal: 0 };
          y.entryCount += 1;
          y.totalGal += gal;
          yearMap.set(yk, y);
        }
        months = [...monthMap.values()]
          .map((m) => ({
            ...m,
            totalGal: Math.round(m.totalGal * 100) / 100,
          }))
          .sort((a, b) => b.key.localeCompare(a.key));
        years = [...yearMap.values()]
          .map((y) => ({
            ...y,
            totalGal: Math.round(y.totalGal * 100) / 100,
          }))
          .sort((a, b) => b.key.localeCompare(a.key));
      }

      setExportMonths(months);
      setExportYears(years);

      const now = new Date();
      const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
      const currentYear = String(now.getFullYear());

      setSelectedMonthKey((prev) => {
        if (prev && months.some((m) => m.key === prev)) return prev;
        if (months.some((m) => m.key === currentMonth)) return currentMonth;
        return months[0]?.key || "";
      });
      setSelectedYearKey((prev) => {
        if (prev && years.some((y) => y.key === prev)) return prev;
        if (years.some((y) => y.key === currentYear)) return currentYear;
        return years[0]?.key || "";
      });
    } catch (e) {
      console.error("Load export periods error:", e);
      setExportMonths([]);
      setExportYears([]);
      showToast({
        type: "error",
        title: "Could not load export periods",
        message: e?.message || "Try refreshing Settings.",
      });
    } finally {
      setExportPeriodsLoading(false);
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const suffix = await InventoryService.getPaintExternalSuffix();
        setPaintSuffix(suffix || "");
      } catch (e) {
        console.error("Load paint suffix error:", e);
      }
    })();
  }, []);

  useEffect(() => {
    if (!isAdmin) {
      if (String(panel).startsWith("admin")) setPanel("root");
      return;
    }
    loadUsers();
    loadExportPeriods();
  }, [isAdmin]);

  useEffect(() => {
    if (panel === "admin-users" && isAdmin) loadUsers();
    if (panel === "admin-export" && isAdmin) loadExportPeriods();
  }, [panel, isAdmin]);

  useEffect(() => {
    if (panel !== "admin-waste-prices" || !isAdmin) return;
    let cancelled = false;
    (async () => {
      setWastePricesPanelLoading(true);
      try {
        const saved = await InventoryService.getWastePrices();
        if (cancelled) return;
        const inputs = { paint: "", clear_toner: "", primer: "", acetone: "" };
        for (const key of Object.keys(inputs)) {
          const v = saved?.[key];
          inputs[key] =
            v != null && Number.isFinite(Number(v)) ? String(v) : "";
        }
        setWastePriceInputs(inputs);
      } catch (e) {
        console.error("Load waste price settings error:", e);
        if (!cancelled) {
          showToast({
            type: "error",
            title: "Could not load waste rates",
            message: e?.message || "Try again.",
          });
        }
      } finally {
        if (!cancelled) setWastePricesPanelLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [panel, isAdmin]);

  useEffect(() => {
    const t = setTimeout(() => {
      setActivityDebouncedQ(activityQuery.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [activityQuery]);

  useEffect(() => {
    if (panel === "admin-user-activity" && isAdmin && activityUser) {
      loadUserActivity();
    }
  }, [panel, isAdmin, activityUser, loadUserActivity]);

  const selectedMonthLabel = useMemo(() => {
    const row = exportMonths.find((m) => m.key === selectedMonthKey);
    if (!row) return "Select month";
    return formatMonthLabel(row.key, row.totalGal);
  }, [exportMonths, selectedMonthKey]);

  const selectedYearLabel = useMemo(() => {
    const row = exportYears.find((y) => y.key === selectedYearKey);
    if (!row) return "Select year";
    return formatYearLabel(row.key, row.totalGal);
  }, [exportYears, selectedYearKey]);

  const handleExportMaterialUsage = () => {
    if (exportTab === "month") {
      const range = rangeForMonth(selectedMonthKey);
      if (!range) {
        showToast({
          type: "error",
          title: "Select a month",
          message: "Choose a month that has material usage to export.",
        });
        return;
      }
      onExportMaterialUsageExcel?.(range.from, range.to);
      return;
    }
    const range = rangeForYear(selectedYearKey);
    if (!range) {
      showToast({
        type: "error",
        title: "Select a year",
        message: "Choose a year that has material usage to export.",
      });
      return;
    }
    onExportMaterialUsageExcel?.(range.from, range.to);
  };

  const handleCreateUser = async () => {
    const name = newUserName.trim();
    if (!name) {
      showToast({
        type: "error",
        title: "Required",
        message: "Enter a user name.",
      });
      return;
    }
    setCreatingUser(true);
    try {
      const result = await UserService.create({
        userName: name,
        role:
          newUserRole === "sales"
            ? "sales"
            : newUserRole === "admin"
              ? "admin"
              : "user",
      });
      if (!result?.success) {
        throw new Error(result?.error || "Could not create user");
      }
      setNewUserName("");
      setNewUserRole("user");
      showToast({
        title: "User created",
        message: `${name} signs in with password "password", then must set a new one.`,
      });
      await loadUsers();
    } catch (e) {
      showToast({
        type: "error",
        title: "Could not create user",
        message: e?.message || "Try a different name.",
      });
    } finally {
      setCreatingUser(false);
    }
  };

  const accountTypeLabel = (role) => {
    const r = String(role || "").toLowerCase();
    if (r === "sales") return "Sales";
    if (r === "admin") return "Admin";
    return "Standard";
  };

  const handleChangeUserRole = async (name, role) => {
    setEditRoleUser(null);
    try {
      const result = await UserService.updateRole(name, role);
      if (!result?.success) {
        throw new Error(result?.error || "Could not update account type");
      }
      await loadUsers();
      showToast({
        title: "Account type updated",
        message: `${name} is now ${accountTypeLabel(role)}. They will see the new access after they sign in again.`,
      });
    } catch (e) {
      showToast({
        type: "error",
        title: "Could not update account type",
        message: e?.message || "Try again.",
      });
    }
  };

  const handleDeleteUser = async (name) => {
    const ok = await confirmAction(
      "Delete user?",
      `Remove ${name} from the login list? This cannot be undone.`,
      { confirmLabel: "Delete", destructive: true },
    );
    if (!ok) return;
    try {
      await UserService.remove(name);
      await loadUsers();
      showToast({ title: "Deleted", message: `${name} removed.` });
    } catch (e) {
      showToast({
        type: "error",
        title: "Delete failed",
        message: e?.message || "Could not delete user.",
      });
    }
  };

  const handleResetPassword = async (name) => {
    const ok = await confirmAction(
      "Reset password?",
      `Set ${name}'s password back to "password"? They will be prompted to choose a new one on next login.`,
      { confirmLabel: "Reset" },
    );
    if (!ok) return;
    try {
      const result = await UserService.resetPassword(name);
      if (!result?.success) {
        throw new Error(result?.error || "Could not reset password");
      }
      await loadUsers();
      showToast({
        title: "Password reset",
        message: `${name} can sign in with "password", then must change it.`,
      });
    } catch (e) {
      showToast({
        type: "error",
        title: "Reset failed",
        message: e?.message || "Could not reset password.",
      });
    }
  };

  const canvasBg = theme.dark
    ? colors.dark.background
    : theme.colors.background;

  const showPanelBack = !isDesktop && panel !== "root";
  const headerBack = showPanelBack ? goBackPanel : onBack;

  const renderDesktopSidebar = () => {
    const sideBg = theme.dark
      ? colors.dark.sidebar
      : theme.colors.surfaceContainerHighest;
    return (
      <View
        style={[
          styles.desktopSidebar,
          {
            backgroundColor: sideBg,
            borderRightColor: theme.dark
              ? colors.dark.border
              : theme.colors.outlineVariant,
          },
        ]}
      >
        <ScrollView
          style={styles.desktopSidebarScroll}
          contentContainerStyle={styles.desktopSidebarContent}
          showsVerticalScrollIndicator={false}
        >
          <AppText
            variant="caption"
            tone="muted"
            style={styles.desktopNavSection}
          >
            General
          </AppText>
          <SettingsMenuRow
            icon="palette-outline"
            title="Appearance"
            compact
            showChevron={false}
            selected={panel === "appearance"}
            onPress={() => setPanel("appearance")}
          />
          <SettingsMenuRow
            icon="account-outline"
            title="Account"
            compact
            showChevron={false}
            selected={panel === "account"}
            onPress={() => setPanel("account")}
          />
          <SettingsMenuRow
            icon="message-text-outline"
            title="Feedback"
            compact
            showChevron={false}
            selected={false}
            onPress={() => promptFeedback({ userName })}
          />
          {isAdmin ? (
            <>
              <AppText
                variant="caption"
                tone="muted"
                style={[styles.desktopNavSection, styles.desktopNavSectionSpaced]}
              >
                Admin
              </AppText>
              <SettingsMenuRow
                icon="account-group-outline"
                title="Users"
                compact
                showChevron={false}
                selected={
                  panel === "admin-users" || panel === "admin-user-activity"
                }
                onPress={() => setPanel("admin-users")}
              />
              <SettingsMenuRow
                icon="file-excel-outline"
                title="Export"
                compact
                showChevron={false}
                selected={panel === "admin-export"}
                onPress={() => setPanel("admin-export")}
              />
              <SettingsMenuRow
                icon="clock-outline"
                title="Overtime"
                compact
                showChevron={false}
                selected={panel === "admin-overtime"}
                onPress={() => setPanel("admin-overtime")}
              />
              <SettingsMenuRow
                icon="numeric-0-box-outline"
                title="Zero quantities"
                compact
                showChevron={false}
                danger
                selected={panel === "admin-zeros"}
                onPress={() => setPanel("admin-zeros")}
              />
              <SettingsMenuRow
                icon="palette-swatch-outline"
                title="Color hex lookup"
                compact
                showChevron={false}
                selected={panel === "admin-hex"}
                onPress={() => setPanel("admin-hex")}
              />
              <SettingsMenuRow
                icon="barcode"
                title="External codes"
                compact
                showChevron={false}
                selected={panel === "admin-codes"}
                onPress={() => setPanel("admin-codes")}
              />
              <SettingsMenuRow
                icon="delete-outline"
                title="Waste tracking rates"
                compact
                showChevron={false}
                selected={panel === "admin-waste-prices"}
                onPress={() => setPanel("admin-waste-prices")}
              />
              <SettingsMenuRow
                icon="file-document-outline"
                title="Safety sheets"
                compact
                showChevron={false}
                selected={panel === "admin-docs"}
                onPress={() => setPanel("admin-docs")}
              />
            </>
          ) : null}
        </ScrollView>
        <View style={styles.desktopSidebarFooter}>
          <AppText variant="caption" tone="muted">
            {displayUserName(userName, "Unknown")}
          </AppText>
          <AppText variant="caption" tone="dim" style={styles.footerVersion}>
            v1.{version?.build ?? "?"}
          </AppText>
        </View>
      </View>
    );
  };

  const renderRoot = () => (
    <AppSurface contentStyle={styles.menuSurfaceContent}>
      <SettingsMenuRow
        icon="palette-outline"
        title="Appearance"
        onPress={() => setPanel("appearance")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="account-outline"
        title="Account"
        description={`Signed in as ${displayUserName(userName, "Unknown")}`}
        onPress={() => setPanel("account")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="message-text-outline"
        title="Feedback"
        onPress={() => promptFeedback({ userName })}
      />
      {isAdmin ? (
        <>
          <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
          <SettingsMenuRow
            icon="shield-account-outline"
            title="Admin"
            onPress={() => setPanel("admin")}
          />
        </>
      ) : null}
    </AppSurface>
  );

  const renderAppearance = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Appearance
      </AppText>
      <View style={styles.settingRow}>
        <View style={styles.settingInfo}>
          <AppText variant="bodyStrong">Dark Mode</AppText>
        </View>
        <Switch
          value={isDarkMode}
          onValueChange={onToggleDarkMode}
          color={theme.colors.primary}
        />
      </View>
    </AppSurface>
  );

  const renderAccount = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Account
      </AppText>
      <View style={styles.settingRow}>
        <View style={styles.settingInfo}>
          <AppText variant="bodyStrong">Current user</AppText>
          <AppText
            variant="caption"
            tone="muted"
            style={styles.settingDescription}
          >
            Logged in as: {displayUserName(userName, "Unknown")}
          </AppText>
        </View>
      </View>
      <Divider
        style={[
          styles.divider,
          { backgroundColor: theme.colors.outlineVariant },
        ]}
      />
      <AppButton
        mode="outlined"
        onPress={onSwitchUser}
        style={styles.switchUserButton}
        icon="account-switch"
      >
        Sign out / Switch user
      </AppButton>
    </AppSurface>
  );

  const renderAdminHub = () => (
    <AppSurface contentStyle={styles.menuSurfaceContent}>
      <SettingsMenuRow
        icon="account-group-outline"
        title="Users"
        onPress={() => setPanel("admin-users")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="file-excel-outline"
        title="Export"
        onPress={() => setPanel("admin-export")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="clock-outline"
        title="Overtime"
        onPress={() => setPanel("admin-overtime")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="numeric-0-box-outline"
        title="Zero quantities"
        onPress={() => setPanel("admin-zeros")}
        danger
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="palette-swatch-outline"
        title="Color hex lookup"
        onPress={() => setPanel("admin-hex")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="barcode"
        title="External codes"
        onPress={() => setPanel("admin-codes")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="delete-outline"
        title="Waste tracking rates"
        onPress={() => setPanel("admin-waste-prices")}
      />
      <Divider style={{ backgroundColor: theme.colors.outlineVariant }} />
      <SettingsMenuRow
        icon="file-document-outline"
        title="Safety sheets"
        onPress={() => setPanel("admin-docs")}
      />
    </AppSurface>
  );

  const renderAdminUsers = () => (
    <>
      <AppSurface>
        <AppText variant="sectionTitle" style={styles.sectionTitle}>
          User accounts
        </AppText>
        <AppText
          variant="caption"
          tone="muted"
          style={styles.settingDescription}
        >
          New accounts start with password "password" and must change it on
          first login. Sales can only view inventory. Admins have full access.
        </AppText>
        <TextInput
          label="New user name"
          value={newUserName}
          onChangeText={setNewUserName}
          mode="outlined"
          autoCapitalize="words"
          autoCorrect={false}
          style={styles.userInput}
        />
        <Menu
          visible={roleMenuOpen}
          onDismiss={() => setRoleMenuOpen(false)}
          anchor={
            <Pressable onPress={() => setRoleMenuOpen(true)}>
              <TextInput
                label="Account type"
                value={accountTypeLabel(newUserRole)}
                mode="outlined"
                editable={false}
                style={[styles.userInput, { pointerEvents: "none" }]}
                right={<TextInput.Icon icon="menu-down" />}
              />
            </Pressable>
          }
        >
          <Menu.Item
            title="Standard"
            onPress={() => {
              setNewUserRole("user");
              setRoleMenuOpen(false);
            }}
          />
          <Menu.Item
            title="Sales"
            onPress={() => {
              setNewUserRole("sales");
              setRoleMenuOpen(false);
            }}
          />
          <Menu.Item
            title="Admin"
            onPress={() => {
              setNewUserRole("admin");
              setRoleMenuOpen(false);
            }}
          />
        </Menu>
        <AppButton
          mode="contained"
          onPress={handleCreateUser}
          loading={creatingUser}
          disabled={creatingUser || !newUserName.trim()}
          icon="account-plus"
          style={styles.userCreateBtn}
        >
          Create user
        </AppButton>
        {usersLoading && !users.length ? (
          <SkeletonRows count={2}/>
        ) : users.length === 0 ? (
          <AppText variant="caption" tone="muted" style={{ marginTop: 10 }}>
            No users yet. Created accounts appear in the login dropdown.
          </AppText>
        ) : (
          <View style={styles.userList}>
            {users.map((u) => {
              const isLockedRole =
                String(u.user_name || "").trim().toLowerCase() === "admin123";
              return (
              <View key={u.id || u.user_name} style={styles.userRow}>
                <Pressable
                  style={styles.userRowInfo}
                  onPress={() => openUserActivity(u.user_name)}
                >
                  <AppText variant="bodyStrong">{displayUserName(u.user_name)}</AppText>
                  {isLockedRole ? (
                    <AppText variant="caption" tone="muted">
                      Admin · tap for activity
                    </AppText>
                  ) : (
                    <Menu
                      visible={editRoleUser === u.user_name}
                      onDismiss={() => setEditRoleUser(null)}
                      anchor={
                        <Pressable
                          onPress={(e) => {
                            e?.stopPropagation?.();
                            setEditRoleUser(u.user_name);
                          }}
                        >
                          <AppText variant="caption" tone="muted">
                            {accountTypeLabel(u.role)} · change
                          </AppText>
                        </Pressable>
                      }
                    >
                      <Menu.Item
                        title="Standard"
                        onPress={() => handleChangeUserRole(u.user_name, "user")}
                      />
                      <Menu.Item
                        title="Sales"
                        onPress={() =>
                          handleChangeUserRole(u.user_name, "sales")
                        }
                      />
                      <Menu.Item
                        title="Admin"
                        onPress={() =>
                          handleChangeUserRole(u.user_name, "admin")
                        }
                      />
                    </Menu>
                  )}
                  <AppText
                    variant="caption"
                    tone="muted"
                    style={styles.userPasswordLine}
                  >
                    {u.must_change_password
                      ? "Must change password on next login"
                      : "Password set"}
                  </AppText>
                </Pressable>
                <View style={styles.userRowActions}>
                  <AppButton
                    mode="text"
                    compact
                    onPress={() => setMessageUser(u.user_name)}
                  >
                    Message
                  </AppButton>
                  <AppButton
                    mode="text"
                    compact
                    onPress={() => openUserActivity(u.user_name)}
                  >
                    Activity
                  </AppButton>
                  <AppButton
                    mode="text"
                    compact
                    onPress={() => handleResetPassword(u.user_name)}
                  >
                    Reset
                  </AppButton>
                  <AppButton
                    mode="text"
                    compact
                    textColor={theme.colors.error}
                    onPress={() => handleDeleteUser(u.user_name)}
                  >
                    Delete
                  </AppButton>
                </View>
              </View>
              );
            })}
          </View>
        )}
      </AppSurface>
      <AppSurface>
        <AppText variant="sectionTitle" style={styles.sectionTitle}>
          Login history
        </AppText>
        <AppButton
          mode="outlined"
          onPress={() => setLoginHistoryOpen(true)}
          style={styles.adminButton}
          icon="account-clock"
        >
          User login history
        </AppButton>
      </AppSurface>
    </>
  );

  const parseActivityDate = (ts) => {
    if (!ts) return null;
    const raw = String(ts).trim();
    const glued = raw.match(
      /^(\d{4}-\d{2}-\d{2})(?:[T\s]+)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i,
    );
    if (glued) {
      let hour = parseInt(glued[2], 10);
      const minute = parseInt(glued[3], 10);
      const second = glued[4] ? parseInt(glued[4], 10) : 0;
      const ampm = (glued[5] || "").toUpperCase();
      if (ampm === "PM" && hour !== 12) hour += 12;
      if (ampm === "AM" && hour === 12) hour = 0;
      const parsed = new Date(
        `${glued[1]}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
      );
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const formatActivityTime = (ts) => {
    const d = parseActivityDate(ts);
    if (!d) return ts ? String(ts) : "—";
    return d.toLocaleString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  const renderAdminUserActivity = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        {activityUser || "User"} activity
      </AppText>
      <SegmentedButtons
        value={activityRange}
        onValueChange={setActivityRange}
        style={styles.activityRange}
        buttons={[
          { value: "day", label: "Day" },
          { value: "week", label: "Week" },
          { value: "month", label: "Month" },
          { value: "all", label: "All" },
        ]}
      />
      <OutlinedSearchInput
        value={activityQuery}
        onChangeText={setActivityQuery}
        placeholder="Search actions, items, jobs…"
        style={styles.activitySearch}
      />
      <View style={styles.activityMetaRow}>
        {activityLoading && !activityRows.length ? (
          <SkeletonBlock height={13} width={72} />
        ) : (
          <AppText variant="caption" tone="muted">
            {activityCount} event{activityCount === 1 ? "" : "s"}
          </AppText>
        )}
        <AppButton
          mode="text"
          compact
          onPress={loadUserActivity}
          disabled={activityLoading}
        >
          Refresh
        </AppButton>
      </View>
      {activityLoading && activityRows.length === 0 ? (
        <SkeletonRows count={2}/>
      ) : activityRows.length === 0 ? (
        <AppText variant="caption" tone="muted" style={{ marginTop: 12 }}>
          No activity in this range
          {activityDebouncedQ ? " matching your search" : ""}.
        </AppText>
      ) : (
        <View style={styles.activityList}>
          {activityRows.map((row) => {
            const accent = getActionColor(
              row.kind === "login" ? "login" : row.actionType || row.action,
              row.actionType ? { _actionType: row.actionType } : undefined,
            );
            return (
              <View
                key={row.id}
                style={[
                  styles.activityRow,
                  { borderBottomColor: theme.colors.outlineVariant },
                ]}
              >
                <View
                  style={[styles.activityDot, { backgroundColor: accent }]}
                />
                <View style={styles.activityBody}>
                  <AppText variant="bodyStrong">{row.title}</AppText>
                  {row.detail ? (
                    <AppText variant="caption" tone="muted" numberOfLines={2}>
                      {row.detail}
                    </AppText>
                  ) : null}
                  <AppText
                    variant="caption"
                    tone="dim"
                    style={styles.activityTime}
                  >
                    {formatActivityTime(row.timestamp)}
                  </AppText>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </AppSurface>
  );

  const renderAdminExport = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Inventory
      </AppText>
      <AppButton
        mode="outlined"
        onPress={onExportExcel}
        style={styles.adminButton}
        icon="file-excel"
      >
        Export inventory to Excel
      </AppButton>
      <Divider
        style={[
          styles.divider,
          { backgroundColor: theme.colors.outlineVariant },
        ]}
      />
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Material usage
      </AppText>
      <SegmentedButtons
        value={exportTab}
        onValueChange={setExportTab}
        style={styles.exportTabs}
        buttons={[
          { value: "month", label: "Month" },
          { value: "year", label: "Year" },
        ]}
      />
      {exportPeriodsLoading ? (
        <SkeletonRows count={2}/>
      ) : exportTab === "month" ? (
        <Menu
          visible={monthMenuOpen}
          onDismiss={() => setMonthMenuOpen(false)}
          anchor={
            <Pressable onPress={() => setMonthMenuOpen(true)}>
              <TextInput
                label="Month"
                value={selectedMonthLabel}
                mode="outlined"
                editable={false}
                style={[styles.adminInput, { pointerEvents: "none" }]}
                right={<TextInput.Icon icon="menu-down" />}
              />
            </Pressable>
          }
          contentStyle={styles.exportMenuContent}
        >
          {exportMonths.length === 0 ? (
            <Menu.Item disabled title="No months with usage yet" />
          ) : (
            exportMonths.map((m) => (
              <Menu.Item
                key={m.key}
                onPress={() => {
                  setSelectedMonthKey(m.key);
                  setMonthMenuOpen(false);
                }}
                title={formatMonthLabel(m.key, m.totalGal)}
              />
            ))
          )}
        </Menu>
      ) : (
        <Menu
          visible={yearMenuOpen}
          onDismiss={() => setYearMenuOpen(false)}
          anchor={
            <Pressable onPress={() => setYearMenuOpen(true)}>
              <TextInput
                label="Year"
                value={selectedYearLabel}
                mode="outlined"
                editable={false}
                style={[styles.adminInput, { pointerEvents: "none" }]}
                right={<TextInput.Icon icon="menu-down" />}
              />
            </Pressable>
          }
          contentStyle={styles.exportMenuContent}
        >
          {exportYears.length === 0 ? (
            <Menu.Item disabled title="No years with usage yet" />
          ) : (
            exportYears.map((y) => (
              <Menu.Item
                key={y.key}
                onPress={() => {
                  setSelectedYearKey(y.key);
                  setYearMenuOpen(false);
                }}
                title={formatYearLabel(y.key, y.totalGal)}
              />
            ))
          )}
        </Menu>
      )}
      <AppButton
        mode="outlined"
        onPress={handleExportMaterialUsage}
        style={styles.adminButton}
        icon="file-excel"
        disabled={
          exportPeriodsLoading ||
          (exportTab === "month" ? !selectedMonthKey : !selectedYearKey)
        }
      >
        Export Material Usage to Excel
      </AppButton>
    </AppSurface>
  );

  const renderAdminOvertime = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Overtime
      </AppText>
      <View style={styles.settingRow}>
        <View style={styles.settingInfo}>
          <AppText variant="bodyStrong">Material Usage Overtime</AppText>
          <AppText
            variant="caption"
            tone="muted"
            style={styles.settingDescription}
          >
            On: Day 6:00am–4:25pm · Swing 4:26pm–2:30am
            {"\n"}
            Off: Day 6:00am–3:25pm · Swing 3:26pm–12:30am
          </AppText>
        </View>
        <Switch
          value={materialUsageOvertime}
          onValueChange={(v) => onSetMaterialUsageOvertime?.(v)}
          color={theme.colors.primary}
        />
      </View>
    </AppSurface>
  );

  const renderAdminZeros = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Zero quantities
      </AppText>
      <AppText variant="caption" tone="muted" style={styles.blockHint}>
        Sets custom paint and stain quantities to 0. Does not delete items.
      </AppText>
      <AppButton
        mode="outlined"
        onPress={onZeroCustomQuantities}
        style={styles.adminButton}
        icon="numeric-0-box"
        textColor={theme.colors.error}
      >
        Zero all custom color quantities
      </AppButton>
      <Divider
        style={[
          styles.divider,
          { backgroundColor: theme.colors.outlineVariant },
        ]}
      />
      <AppText variant="caption" tone="muted" style={styles.blockHint}>
        Custom colors with no activity in the past 2 days.
      </AppText>
      <AppButton
        mode="outlined"
        onPress={onZeroStaleCustomQuantities}
        style={styles.adminButton}
        icon="timer-sand"
        textColor={theme.colors.error}
      >
        Zero custom colors idle 2+ days
      </AppButton>
    </AppSurface>
  );

  const renderAdminHex = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Fill missing color hex
      </AppText>
      <AppText variant="caption" tone="muted" style={styles.blockHint}>
        Looks up missing hex codes for custom colors.
      </AppText>
      <AppButton
        mode="contained"
        onPress={onFillMissingCustomHex}
        style={styles.adminButton}
        icon="palette-swatch"
        loading={hexBackfillRunning}
        disabled={hexBackfillRunning || !onFillMissingCustomHex}
      >
        {hexBackfillRunning
          ? "Lookup running…"
          : "Look up missing custom hex colors"}
      </AppButton>
    </AppSurface>
  );

  const renderAdminCodes = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Paint external code suffix
      </AppText>
      <AppText
        variant="caption"
        tone="muted"
        style={styles.settingDescription}
      >
        Added to the end of paint IDs.
      </AppText>
      <TextInput
        label="Suffix (optional)"
        value={paintSuffix}
        onChangeText={setPaintSuffix}
        mode="outlined"
        style={styles.adminInput}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder=""
        editable={!savingSuffix}
      />
      <AppButton
        mode="outlined"
        style={styles.adminButton}
        disabled={savingSuffix}
        onPress={async () => {
          try {
            setSavingSuffix(true);
            const result = await InventoryService.setPaintExternalSuffix(
              paintSuffix,
              userName || "unknown",
            );
            if (!result?.success) {
              Alert.alert("Error", result?.error || "Failed to save suffix.");
            } else {
              const confirmed =
                await InventoryService.getPaintExternalSuffix();
              setPaintSuffix(confirmed || "");
              Alert.alert("Saved", "Paint external suffix updated.");
            }
          } catch (e) {
            console.error("Save paint suffix error:", e);
            Alert.alert("Error", e?.message || "Failed to save suffix.");
          } finally {
            setSavingSuffix(false);
          }
        }}
      >
        {savingSuffix ? "Saving..." : "Save Suffix"}
      </AppButton>
    </AppSurface>
  );

  const renderAdminWastePrices = () => (
    <AppSurface>
      <AppText variant="sectionTitle" style={styles.sectionTitle}>
        Waste tracking $/gal
      </AppText>
      <AppText
        variant="caption"
        tone="muted"
        style={styles.settingDescription}
      >
        Default rates for admin waste dollar totals. Leave blank to use the
        inventory average for that bucket.
      </AppText>
      {wastePricesPanelLoading ? (
        <SkeletonRows count={2}/>
      ) : (
        <>
          {WASTE_MATERIALS.map((mat) => (
            <TextInput
              key={mat.key}
              label={`${mat.label} ($/gal)`}
              value={wastePriceInputs[mat.key] ?? ""}
              onChangeText={(text) =>
                setWastePriceInputs((prev) => ({
                  ...prev,
                  [mat.key]: text,
                }))
              }
              mode="outlined"
              style={styles.adminInput}
              keyboardType="decimal-pad"
              placeholder={WASTE_PRICE_UI_PLACEHOLDERS[mat.key]}
              editable={!savingWastePrices}
            />
          ))}
          <AppButton
            mode="outlined"
            style={styles.adminButton}
            disabled={savingWastePrices || wastePricesPanelLoading}
            onPress={async () => {
              try {
                setSavingWastePrices(true);
                const payload = {};
                for (const mat of WASTE_MATERIALS) {
                  payload[mat.key] = String(
                    wastePriceInputs[mat.key] ?? "",
                  ).trim();
                }
                const result = await InventoryService.setWastePrices(
                  payload,
                  userName || "unknown",
                );
                if (!result?.success) {
                  Alert.alert(
                    "Error",
                    result?.error || "Failed to save waste rates.",
                  );
                  return;
                }
                const confirmed = await InventoryService.getWastePrices();
                const inputs = {
                  paint: "",
                  clear_toner: "",
                  primer: "",
                  acetone: "",
                };
                for (const key of Object.keys(inputs)) {
                  const v = confirmed?.[key];
                  inputs[key] =
                    v != null && Number.isFinite(Number(v)) ? String(v) : "";
                }
                setWastePriceInputs(inputs);
                showToast({
                  type: "success",
                  title: "Waste rates saved",
                  message: "Waste Tracking totals will use these $/gal values.",
                });
              } catch (e) {
                console.error("Save waste prices error:", e);
                Alert.alert("Error", e?.message || "Failed to save waste rates.");
              } finally {
                setSavingWastePrices(false);
              }
            }}
          >
            {savingWastePrices ? "Saving..." : "Save rates"}
          </AppButton>
        </>
      )}
    </AppSurface>
  );

  const renderAdminDocs = () => (
    <AppSurface>
      <AppText variant="caption" tone="muted" style={{ marginBottom: 8 }}>
        Shop floor opens these from Data sheets in the menu. Uploads stay here
        and on that page for admins. Sheets are PDS, SDS, and EDS.
      </AppText>
      <SafetyDocsPanel scope="type" isAdmin={isAdmin} />
    </AppSurface>
  );

  const renderPanelBody = () => {
    switch (panel) {
      case "appearance":
        return renderAppearance();
      case "account":
        return renderAccount();
      case "admin":
        return isAdmin ? renderAdminHub() : renderRoot();
      case "admin-users":
        return isAdmin ? renderAdminUsers() : renderRoot();
      case "admin-user-activity":
        return isAdmin ? renderAdminUserActivity() : renderRoot();
      case "admin-export":
        return isAdmin ? renderAdminExport() : renderRoot();
      case "admin-overtime":
        return isAdmin ? renderAdminOvertime() : renderRoot();
      case "admin-zeros":
        return isAdmin ? renderAdminZeros() : renderRoot();
      case "admin-hex":
        return isAdmin ? renderAdminHex() : renderRoot();
      case "admin-codes":
        return isAdmin ? renderAdminCodes() : renderRoot();
      case "admin-waste-prices":
        return isAdmin ? renderAdminWastePrices() : renderRoot();
      case "admin-docs":
        return isAdmin ? renderAdminDocs() : renderRoot();
      case "root":
      default:
        return renderRoot();
    }
  };

  if (isDesktop) {
    return (
      <View
        style={[
          styles.container,
          styles.desktopContainer,
          { backgroundColor: canvasBg },
        ]}
      >
        <View style={styles.desktopSplit}>
          {renderDesktopSidebar()}
          <ScrollView
            style={styles.desktopContentScroll}
            contentContainerStyle={styles.desktopContentInner}
          >
            {!embeddedInShell ? (
              <PageHeader title={panelTitle} onBack={onBack} />
            ) : null}
            <View style={styles.desktopContentBody}>{renderPanelBody()}</View>
          </ScrollView>
        </View>
        {savingSuffix && (
          <View
            style={[
              styles.suffixSavingOverlay,
              { backgroundColor: colors.semantic.scrimLight },
            ]}
          >
            <View
              style={[
                styles.suffixSavingBox,
                {
                  backgroundColor: theme.colors.surfaceContainerHighest,
                  borderColor: theme.colors.outlineVariant,
                },
              ]}
            >
              <ActivityIndicator size="small" color={theme.colors.primary} />
              <AppText variant="body" style={styles.suffixSavingText}>
                Saving suffix…
              </AppText>
            </View>
          </View>
        )}
        <LoginHistoryModal
          visible={loginHistoryOpen}
          onDismiss={() => setLoginHistoryOpen(false)}
        />
        <SendUserMessageDialog
          visible={!!messageUser}
          initialToUser={messageUser || ""}
          lockedToUser
          onDismiss={() => setMessageUser(null)}
        />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: canvasBg }]}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
      >
        <PageHeader
          title={panelTitle}
          onBack={headerBack}
          embeddedInShell={embeddedInShell && panel === "root"}
        />
        {renderPanelBody()}
        {panel === "root" ? (
          <View style={styles.footer}>
            <AppText variant="caption" tone="muted">
              Signed in as {displayUserName(userName, "Unknown")}
            </AppText>
            <AppText variant="caption" tone="dim" style={styles.footerVersion}>
              v1.{version?.build ?? "?"}
            </AppText>
          </View>
        ) : null}
      </ScrollView>
      {savingSuffix && (
        <View
          style={[
            styles.suffixSavingOverlay,
            { backgroundColor: colors.semantic.scrimLight },
          ]}
        >
          <View
            style={[
              styles.suffixSavingBox,
              {
                backgroundColor: theme.colors.surfaceContainerHighest,
                borderColor: theme.colors.outlineVariant,
              },
            ]}
          >
            <ActivityIndicator size="small" color={theme.colors.primary} />
            <AppText variant="body" style={styles.suffixSavingText}>
              Saving suffix…
            </AppText>
          </View>
        </View>
      )}
      <LoginHistoryModal
        visible={loginHistoryOpen}
        onDismiss={() => setLoginHistoryOpen(false)}
      />
      <SendUserMessageDialog
        visible={!!messageUser}
        initialToUser={messageUser || ""}
        lockedToUser
        onDismiss={() => setMessageUser(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  desktopContainer: {
    minHeight: 0,
    ...(Platform.OS === "web" ? { height: "100%" } : null),
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: space[4],
    paddingTop: space[2],
    paddingBottom: space[8],
  },
  sectionTitle: {
    marginBottom: space[2],
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: space[2],
  },
  settingInfo: {
    flex: 1,
    marginRight: space[4],
  },
  settingDescription: {
    marginTop: space[1],
  },
  blockHint: {
    marginBottom: space[2],
  },
  divider: {
    marginVertical: space[4],
  },
  switchUserButton: {
    marginTop: space[2],
  },
  adminInput: {
    marginTop: space[2],
    marginBottom: space[3],
  },
  exportTabs: {
    marginBottom: space[2],
  },
  exportMenuContent: {
    maxHeight: 280,
  },
  adminButton: {
    marginTop: space[2],
  },
  userInput: {
    marginTop: space[2],
  },
  userCreateBtn: {
    marginTop: space[3],
  },
  userList: {
    marginTop: space[4],
    gap: space[1],
  },
  userRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[2],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(128,128,128,0.25)",
  },
  userRowInfo: {
    flex: 1,
    minWidth: 0,
  },
  userRowActions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  userPasswordLine: {
    marginTop: 2,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  activityRange: {
    marginTop: space[2],
    marginBottom: space[3],
  },
  activitySearch: {
    marginBottom: space[2],
  },
  activityMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: space[2],
  },
  activityList: {
    marginTop: space[1],
  },
  activityRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  activityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 6,
  },
  activityBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  activityTime: {
    marginTop: 2,
  },
  webWrapper: {
    width: "100%",
    maxWidth: 700,
    alignSelf: "center",
  },
  webScrollContent: {
    alignItems: "center",
  },
  footer: {
    marginTop: space[6],
    marginBottom: space[4],
    alignItems: "center",
    gap: space[1],
  },
  footerVersion: {
    opacity: 0.85,
  },
  suffixSavingOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    justifyContent: "center",
    alignItems: "center",
  },
  suffixSavingBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[4],
    paddingHorizontal: space[5],
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  suffixSavingText: {
    marginLeft: space[1],
  },
  menuSurfaceContent: {
    paddingVertical: space[1],
    paddingHorizontal: 0,
    gap: 0,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
  },
  menuIconSpacer: {
    width: 22,
  },
  menuRowText: {
    flex: 1,
    minWidth: 0,
  },
  menuRowDescription: {
    marginTop: 2,
  },
  menuRowCompact: {
    paddingVertical: space[2] + 2,
    paddingHorizontal: space[3],
    borderRadius: radius.md,
    marginHorizontal: space[2],
  },
  desktopSplit: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  desktopSidebar: {
    width: 260,
    borderRightWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  desktopSidebarScroll: {
    flex: 1,
  },
  desktopSidebarContent: {
    paddingTop: space[3],
    paddingBottom: space[4],
  },
  desktopNavSection: {
    paddingHorizontal: space[4],
    marginBottom: space[1],
    marginTop: space[1],
    textTransform: "uppercase",
    letterSpacing: 0.6,
    fontSize: 11,
  },
  desktopNavSectionSpaced: {
    marginTop: space[4],
  },
  desktopSidebarFooter: {
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(128,128,128,0.25)",
    gap: 2,
  },
  desktopContentScroll: {
    flex: 1,
    minWidth: 0,
  },
  desktopContentInner: {
    padding: space[4],
    paddingTop: space[2],
    paddingBottom: space[8],
    maxWidth: 720,
  },
  desktopContentBody: {
    width: "100%",
  },
});
