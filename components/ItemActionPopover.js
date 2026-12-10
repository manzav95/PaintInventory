import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  Modal,
  Pressable,
  Platform,
  useWindowDimensions,
  ScrollView,
} from "react-native";
import { Text, IconButton, Divider, useTheme, TextInput } from "react-native-paper";
import AppButton from "./ui/AppButton";
import AppSheet, { SheetChoiceRow } from "./ui/AppSheet";
import { colors } from "../theme/tokens";
import { popupSurfaceColor } from "../utils/themeColors";
import { useAppLayout } from "../utils/layout";

const PANEL_WIDTH = 280;

function MenuRow({ title, detail, trailing, onPress, theme }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuRow,
        pressed && {
          backgroundColor: theme.dark
            ? "rgba(255,255,255,0.06)"
            : "rgba(0,0,0,0.04)",
        },
      ]}
    >
      <View style={styles.menuRowText}>
        <Text style={[styles.menuTitle, { color: theme.colors.onSurface }]}>
          {title}
        </Text>
        {detail ? (
          <Text
            style={[
              styles.menuDetail,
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

/**
 * Inventory item actions.
 * Caret popup on desktop / landscape; bottom sheet on phone portrait.
 */
export default function ItemActionPopover({
  visible,
  anchor = { pageX: 0, pageY: 0 },
  itemName,
  jobs = [],
  showRelatedJobs = true,
  showEditDetails = false,
  allowAddJobs = false,
  onClose,
  onViewTransactions,
  onDataSheets,
  onEditDetails,
  onAddJob,
}) {
  const theme = useTheme();
  const { isMobilePortrait } = useAppLayout();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [view, setView] = useState("menu"); // 'menu' | 'jobs'
  const [jobDraft, setJobDraft] = useState("");
  const [addingJob, setAddingJob] = useState(false);
  const [addJobError, setAddJobError] = useState("");
  const panelFill = popupSurfaceColor(theme);
  const heldName = useRef("");
  if (itemName) heldName.current = String(itemName);
  const sheetTitle =
    view === "jobs" ? "Related jobs" : heldName.current || itemName || "Item";

  useEffect(() => {
    if (visible) {
      setView("menu");
      setJobDraft("");
      setAddJobError("");
      setAddingJob(false);
    }
  }, [visible]);

  const panelWidth = Math.min(PANEL_WIDTH, Math.max(240, windowWidth - 16));
  const jobCount = Array.isArray(jobs) ? jobs.length : 0;

  const panelPos = useMemo(() => {
    const gap = 10;
    const caretSize = 10;
    const margin = 8;
    const x = Number(anchor?.pageX) || windowWidth / 2;
    const y = Number(anchor?.pageY) || 80;

    let estimate = 56 + 16;
    if (showRelatedJobs) estimate += 68;
    estimate += 68;
    if (typeof onDataSheets === "function") estimate += 68;
    if (showEditDetails) estimate += 68;
    if (allowAddJobs) estimate += 72;
    const preferredHeight = Math.min(360, estimate);

    const spaceBelow = windowHeight - y - margin;
    const spaceAbove = y - margin;
    const placement =
      spaceBelow < preferredHeight && spaceAbove > spaceBelow
        ? "above"
        : "below";
    const available = placement === "above" ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(
      140,
      Math.min(360, available - gap - caretSize),
    );

    const preferredLeft = x - panelWidth / 2;
    const left = Math.max(
      margin,
      Math.min(preferredLeft, windowWidth - panelWidth - margin),
    );
    const caretLeft = Math.max(
      12,
      Math.min(x - left - caretSize, panelWidth - 24),
    );

    if (placement === "above") {
      return {
        placement,
        bottom: Math.max(margin, windowHeight - y + gap),
        left,
        caretLeft,
        maxHeight,
      };
    }
    return {
      placement,
      top: Math.max(margin + caretSize, y + gap),
      left,
      caretLeft,
      maxHeight,
    };
  }, [
    anchor?.pageX,
    anchor?.pageY,
    panelWidth,
    windowWidth,
    windowHeight,
    showRelatedJobs,
    showEditDetails,
    allowAddJobs,
    onDataSheets,
  ]);

  const close = () => {
    setJobDraft("");
    setAddJobError("");
    onClose?.();
  };

  const submitJob = async () => {
    const job = String(jobDraft || "").trim();
    if (!job) {
      setAddJobError("Enter a job number.");
      return;
    }
    if (typeof onAddJob !== "function") return;
    setAddingJob(true);
    setAddJobError("");
    try {
      const result = await onAddJob(job);
      if (result && result.success === false) {
        setAddJobError(result.error || "Could not add job.");
        return;
      }
      setJobDraft("");
    } catch (e) {
      setAddJobError(e?.message || "Could not add job.");
    } finally {
      setAddingJob(false);
    }
  };

  const jobsDetail =
    jobCount === 0
      ? "No job numbers yet"
      : jobCount === 1
        ? "1 job number"
        : `${jobCount} job numbers`;
  const jobsTrailing = (
    <View
      style={[styles.countPill, { backgroundColor: colors.brand.accent }]}
    >
      <Text
        style={[styles.countPillText, { color: colors.brand.onPrimaryDark }]}
      >
        {jobCount}
      </Text>
    </View>
  );
  const actionItems = [];
  if (showRelatedJobs) {
    actionItems.push({
      key: "jobs",
      title: "Related jobs",
      detail: jobsDetail,
      trailing: jobsTrailing,
      onPress: () => setView("jobs"),
    });
  }
  actionItems.push({
    key: "transactions",
    title: "Transactions",
    detail: "View check-in / check-out history",
    onPress: () => {
      close();
      onViewTransactions?.();
    },
  });
  if (typeof onDataSheets === "function") {
    actionItems.push({
      key: "sheets",
      title: "Data sheets",
      detail: "SDS, PDS, and EDS",
      onPress: () => {
        close();
        onDataSheets();
      },
    });
  }
  if (showEditDetails) {
    actionItems.push({
      key: "edit",
      title: "Edit item details",
      detail: "Open item settings",
      onPress: () => {
        close();
        onEditDetails?.();
      },
    });
  }

  const menuList = isMobilePortrait ? (
    <SheetChoiceRow
      theme={theme}
      items={actionItems.map(({ key, title, trailing, onPress }) => ({
        key,
        title,
        trailing,
        onPress,
      }))}
    />
  ) : (
    <View style={styles.menuList}>
      {actionItems.map((item, idx) => (
        <React.Fragment key={item.key}>
          {idx > 0 ? <Divider /> : null}
          <MenuRow
            theme={theme}
            title={item.title}
            detail={item.detail}
            onPress={item.onPress}
            trailing={item.trailing}
          />
        </React.Fragment>
      ))}
    </View>
  );

  const jobsList = (
    <>
      {jobCount === 0 ? (
        <Text
          style={[styles.emptyJobs, { color: theme.colors.onSurfaceVariant }]}
        >
          No related job numbers for this item.
        </Text>
      ) : (
        jobs.map((job, idx) => (
          <View key={`${job}-${idx}`}>
            {idx > 0 ? <Divider /> : null}
            <View style={styles.jobRow}>
              <Text style={[styles.jobText, { color: theme.colors.onSurface }]}>
                {job}
              </Text>
            </View>
          </View>
        ))
      )}
    </>
  );

  const addJobForm = allowAddJobs ? (
    <View
      style={[
        styles.addJobBlock,
        { borderTopColor: theme.colors.outlineVariant },
      ]}
    >
      <TextInput
        mode="outlined"
        dense
        label="Job number"
        value={jobDraft}
        onChangeText={(v) => {
          setJobDraft(v);
          if (addJobError) setAddJobError("");
        }}
        placeholder="e.g. 12345"
        disabled={addingJob}
        style={styles.addJobInput}
        onSubmitEditing={submitJob}
        returnKeyType="done"
      />
      {addJobError ? (
        <Text style={[styles.addJobError, { color: theme.colors.error }]}>
          {addJobError}
        </Text>
      ) : null}
      <AppButton
        mode="contained"
        compact
        icon="plus"
        loading={addingJob}
        disabled={addingJob || !String(jobDraft || "").trim()}
        onPress={submitJob}
        style={styles.addJobBtn}
      >
        Add job
      </AppButton>
    </View>
  ) : null;

  if (isMobilePortrait) {
    return (
      <AppSheet
        visible={visible}
        onDismiss={close}
        title={sheetTitle}
        keyboard={view === "jobs" && allowAddJobs}
      >
        {view === "jobs" ? (
          <AppButton mode="text" compact onPress={() => setView("menu")}>
            Back
          </AppButton>
        ) : null}
        {view === "menu" ? (
          menuList
        ) : (
          <View>
            {jobsList}
            {addJobForm}
          </View>
        )}
      </AppSheet>
    );
  }

  if (!visible) return null;

  const above = panelPos.placement === "above";

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={close}
    >
      <View style={styles.modalRoot}>
        <Pressable
          style={styles.backdrop}
          onPress={close}
          accessibilityLabel="Dismiss"
        />
        <View
          style={[
            styles.panelAnchor,
            {
              left: panelPos.left,
              width: panelWidth,
              pointerEvents: "box-none",
              ...(above ? { bottom: panelPos.bottom } : { top: panelPos.top }),
            },
          ]}
        >
          {!above ? (
            <>
              <View
                style={[
                  styles.caret,
                  {
                    left: panelPos.caretLeft,
                    borderBottomColor: theme.colors.outlineVariant,
                  },
                ]}
              />
              <View
                style={[
                  styles.caretInner,
                  {
                    left: panelPos.caretLeft + 1,
                    borderBottomColor: panelFill,
                  },
                ]}
              />
            </>
          ) : null}
          <View
            style={[
              styles.panel,
              {
                backgroundColor: panelFill,
                borderColor: theme.colors.outlineVariant,
                maxHeight: panelPos.maxHeight,
              },
            ]}
          >
            <View style={styles.panelHeader}>
              {view === "jobs" ? (
                <IconButton
                  icon="arrow-left"
                  size={18}
                  onPress={() => setView("menu")}
                  style={styles.headerBtn}
                  accessibilityLabel="Back"
                />
              ) : (
                <View style={styles.headerBtnSpacer} />
              )}
              <Text
                style={[styles.title, { color: theme.colors.onSurface }]}
                numberOfLines={1}
              >
                {sheetTitle}
              </Text>
              <IconButton
                icon="close"
                size={18}
                onPress={close}
                style={styles.headerBtn}
                accessibilityLabel="Close"
              />
            </View>

            {view === "menu" ? (
              menuList
            ) : (
              <View style={styles.jobsPane}>
                <ScrollView
                  style={styles.jobsScroll}
                  contentContainerStyle={styles.jobsContent}
                  keyboardShouldPersistTaps="handled"
                >
                  {jobsList}
                </ScrollView>
                {addJobForm}
              </View>
            )}
          </View>
          {above ? (
            <>
              <View
                style={[
                  styles.caretDownInner,
                  {
                    left: panelPos.caretLeft + 1,
                    borderTopColor: panelFill,
                  },
                ]}
              />
              <View
                style={[
                  styles.caretDown,
                  {
                    left: panelPos.caretLeft,
                    borderTopColor: theme.colors.outlineVariant,
                  },
                ]}
              />
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.28)",
  },
  panelAnchor: {
    position: "absolute",
  },
  caret: {
    position: "absolute",
    top: -9,
    width: 0,
    height: 0,
    borderLeftWidth: 9,
    borderRightWidth: 9,
    borderBottomWidth: 9,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    zIndex: 2,
  },
  caretInner: {
    position: "absolute",
    top: -7,
    width: 0,
    height: 0,
    borderLeftWidth: 8,
    borderRightWidth: 8,
    borderBottomWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    zIndex: 3,
  },
  caretDown: {
    position: "absolute",
    bottom: -9,
    width: 0,
    height: 0,
    borderLeftWidth: 9,
    borderRightWidth: 9,
    borderTopWidth: 9,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    zIndex: 2,
  },
  caretDownInner: {
    position: "absolute",
    bottom: -7,
    width: 0,
    height: 0,
    borderLeftWidth: 8,
    borderRightWidth: 8,
    borderTopWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    zIndex: 3,
  },
  panel: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 12,
    width: "100%",
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? {
          boxSizing: "border-box",
          boxShadow: "0px 8px 24px rgba(0,0,0,0.28)",
        }
      : {
          elevation: 8,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.22,
          shadowRadius: 10,
        }),
  },
  panelHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 0,
    marginBottom: 4,
    minHeight: 36,
  },
  headerBtn: {
    margin: 0,
  },
  headerBtnSpacer: {
    width: 34,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  menuList: {
    paddingBottom: 4,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  menuRowText: {
    flex: 1,
    minWidth: 0,
  },
  menuTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  menuDetail: {
    fontSize: 12,
    marginTop: 2,
  },
  countPill: {
    minWidth: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  countPillText: {
    fontSize: 13,
    fontWeight: "700",
  },
  jobsScroll: {
    maxHeight: 180,
  },
  jobsContent: {
    paddingHorizontal: 8,
    paddingBottom: 8,
  },
  jobsPane: {
    minHeight: 0,
  },
  emptyJobs: {
    fontSize: 13,
    paddingVertical: 16,
    paddingHorizontal: 8,
    textAlign: "center",
  },
  jobRow: {
    paddingVertical: 12,
    paddingHorizontal: 6,
  },
  addJobBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    paddingHorizontal: 4,
    gap: 8,
  },
  addJobInput: {
    backgroundColor: "transparent",
  },
  addJobError: {
    fontSize: 12,
    marginTop: -2,
  },
  addJobBtn: {
    alignSelf: "stretch",
  },
  jobText: {
    fontSize: 15,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
