import { SkeletonRows } from "../components/SkeletonBlock";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
  Platform,
  Pressable,
  Image,
  Modal,
  Animated,
} from "react-native";
import {
  Text,
  TextInput,
  useTheme,
  ActivityIndicator,
  IconButton,
  SegmentedButtons,
  Menu,
} from "react-native-paper";
import AppButton from "../components/ui/AppButton";
import PageHeader from "../components/PageHeader";
import { AppEmptyState } from "../components/ui";
import StainFormulaService from "../services/stainFormulaService";
import * as MailComposer from "expo-mail-composer";
import * as FileSystem from "expo-file-system/legacy";
import showToast from "../utils/showToast";
import confirmAction from "../utils/confirmAction";
import { space, radius, colors, type, mutedTextColor } from "../theme/tokens";
import { nestedSurfaceColor, popupSurfaceColor } from "../utils/themeColors";
import { displayUserName } from "../utils/displayUserName";
import {
  copyFormulaStep,
  peekFormulaStep,
  subscribeFormulaStepClipboard,
} from "../utils/formulaStepClipboard";

const SPECIES = ["White Oak", "Maple", "Alder", "Walnut", "Cherry", "Beech", "Red Oak"];
const FORMULA_PAGE_SIZE = 50;
const NOTE_CATEGORIES = ["general", "color", "application", "drying", "adhesion", "quality"];

function formatDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[2]}/${iso[3]}/${iso[1]}`;
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!slash) return text;
  const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
  return `${slash[1].padStart(2, "0")}/${slash[2].padStart(2, "0")}/${year}`;
}

function formatWhen(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return formatDate(ts);
  const date = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const suffix = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${date}, ${hours}:${minutes} ${suffix}`;
}

function qtyLabel(ing) {
  const qty = ing.quantityText || "";
  const unit = ing.unit || "";
  return [qty, unit].filter(Boolean).join(" ");
}

function stepCardLayout(count, wide) {
  if (!wide) return null;
  const gap = space[3] || 10;
  if (count <= 1) return { width: "100%", minWidth: 0 };
  return Platform.OS === "web"
    ? { width: `calc((100% - ${gap}px) / 2)`, minWidth: 0 }
    : { flexGrow: 1, flexBasis: 0, minWidth: 0 };
}

function processTone(name) {
  const text = String(name || "").trim().toLowerCase();
  if (!text) return { color: "#9aa4b2", soft: "rgba(154, 164, 178, 0.12)", label: "Process" };
  if (text.includes("dye")) return { color: "#8e24aa", soft: "rgba(142, 36, 170, 0.14)", label: "Dye" };
  if (text.includes("toner")) return { color: "#f9a825", soft: "rgba(249, 168, 37, 0.18)", label: "Toner" };
  if (text.includes("glaze")) return { color: "#e53935", soft: "rgba(229, 57, 53, 0.16)", label: "Glaze" };
  if (/\bprimer\b/.test(text)) return { color: "#ffffff", soft: "rgba(255, 255, 255, 0.12)", label: "Primer" };
  if (/\bpaint\b/.test(text)) return { color: "#1976d2", soft: "rgba(25, 118, 210, 0.14)", label: "Paint" };
  if (text.includes("clear") || text.includes("sealer") || text.includes("top")) {
    return { color: "#ef6c00", soft: "rgba(239, 108, 0, 0.16)", label: "Clear" };
  }
  if (text.includes("stain")) return { color: "#2e7d32", soft: "rgba(46, 125, 50, 0.14)", label: "Stain" };
  return { color: "#9aa4b2", soft: "rgba(154, 164, 178, 0.12)", label: "Process" };
}

function defaultSort(kind) {
  return kind === "standard" ? "alpha" : "number";
}

function classificationLabel(value) {
  if (value === "standard") return "Standard Color";
  if (value === "paint") return "Paint Process";
  return "Custom Stain";
}

function formulaColorCode(formula) {
  const raw = String(formula?.formulaNumber || "").trim();
  const digits = raw.match(/\d{3,6}/);
  if (digits) return digits[0];
  const cleaned = raw.replace(/[^\w.-]+/g, "");
  return cleaned || "formula";
}

function titleWords(value) {
  return String(value || "")
    .split(/(\s+)/)
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join("");
}

function woodLabel(value) {
  const text = String(value || "").trim().toLowerCase();
  if (text === "veneer") return "Veneer";
  if (text === "solid") return "Solid";
  return titleWords(value);
}

function matchFormulaLabel(match) {
  const number = formulaColorCode(match);
  const wood = [String(match.woodSpecies || "").trim(), woodLabel(match.woodType)]
    .filter((part) => {
      const text = String(part || "").trim();
      return text && text.toLowerCase() !== "unknown";
    })
    .join(" · ");
  return wood ? `${number} · ${wood}` : number;
}

function matchPalette(theme) {
  if (theme.dark) {
    return {
      border: "#c5cdd6",
      background: "rgba(207, 216, 227, 0.16)",
      label: "#e8edf2",
      chipBorder: "#9aa4b2",
      chipBg: "#3a424c",
      chipText: "#f3f5f7",
    };
  }
  return {
    border: "#6b7280",
    background: "#e5e7eb",
    label: "#374151",
    chipBorder: "#6b7280",
    chipBg: "#d1d5db",
    chipText: "#111827",
  };
}

function renumberSteps(steps) {
  return (steps || []).map((step, index) => ({ ...step, stepNumber: index + 1 }));
}

function isStepBlank(step) {
  const title = String(step?.processName || "").trim();
  const notes = [step?.notes, step?.importantNotes].filter(Boolean).join("").trim();
  const colorants = (step?.ingredients || []).some((ing) =>
    String(ing.name || ing.rawLine || ing.quantityText || "").trim(),
  );
  return !title && !notes && !colorants && !step?.important;
}

function pruneBlankSteps(steps) {
  return renumberSteps((steps || []).filter((step) => !isStepBlank(step)));
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const size = 0x8000;
  for (let i = 0; i < bytes.length; i += size) {
    binary += String.fromCharCode(...bytes.subarray(i, i + size));
  }
  return btoa(binary);
}

function stepsForView(steps) {
  const list = Array.isArray(steps) ? steps.slice() : [];
  while (list.length) {
    const last = list[list.length - 1];
    const title = String(last.processName || "").trim();
    const notes = [last.notes, last.importantNotes].filter(Boolean).join("").trim();
    const colorants = (last.ingredients || []).some((ing) =>
      String(ing.name || ing.rawLine || ing.quantityText || "").trim(),
    );
    if (title || notes || colorants || last.important) break;
    list.pop();
  }
  return list;
}

function pickFiles(accept, multiple) {
  return new Promise((resolve) => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      resolve([]);
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = !!multiple;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      Promise.all(
        files.map(
          (file) =>
            new Promise((done) => {
              const reader = new FileReader();
              reader.onload = () => done({ filename: file.name, dataBase64: String(reader.result || "") });
              reader.onerror = () => done(null);
              reader.readAsDataURL(file);
            }),
        ),
      ).then((rows) => resolve(rows.filter(Boolean)));
    };
    input.click();
  });
}

function AdjustmentImport({ seed, theme, onCancel, onDone }) {
  const [query, setQuery] = useState(seed.suggestedNumber || "");
  const [hits, setHits] = useState([]);
  const [chosen, setChosen] = useState(null);
  const [note, setNote] = useState(seed.note || "");
  const [steps, setSteps] = useState(seed.steps || []);
  const [busy, setBusy] = useState(false);
  const photo = seed.images?.[0]?.dataBase64
    ? `data:${seed.images[0].mime || "image/jpeg"};base64,${seed.images[0].dataBase64}`
    : seed.sourceBase64
      ? `data:image/jpeg;base64,${seed.sourceBase64}`
      : "";

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setHits([]);
      return undefined;
    }
    let cancel = false;
    const timer = setTimeout(async () => {
      try {
        const data = await StainFormulaService.list({ q: text, classification: "custom", limit: 8 });
        if (cancel) return;
        const rows = data.formulas || data.rows || [];
        setHits(rows);
        const exact = rows.find((row) => String(row.formulaNumber) === text);
        if (exact) setChosen(exact);
      } catch (error) {
        if (!cancel) showToast({ type: "error", title: "Search failed", message: error.message });
      }
    }, 250);
    return () => {
      cancel = true;
      clearTimeout(timer);
    };
  }, [query]);

  const addToStain = async () => {
    if (!chosen?.id || busy) return;
    setBusy(true);
    try {
      const saved = await StainFormulaService.addAdjustment(chosen.id, {
        steps,
        note,
        sourceFile: seed.sourceBase64
          ? { filename: seed.filename || "toner.jpg", dataBase64: seed.sourceBase64 }
          : undefined,
      });
      showToast({ title: "Added to formula", message: saved.formulaNumber || chosen.formulaNumber });
      onDone(saved);
    } catch (error) {
      showToast({ type: "error", title: "Could not add this step", message: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={[styles.title, { color: theme.colors.onSurface, fontSize: 28, lineHeight: 34 }]}>Add Toner or Glaze</Text>
      <Text style={{ color: theme.colors.onSurfaceVariant }}>
        This photo is a fix for an existing custom stain. Confirm the stain, or search if the number is wrong.
      </Text>
      {photo ? <Image source={{ uri: photo }} style={[styles.headerPhoto, { width: 160, height: 120, marginTop: 8 }]} resizeMode="cover" /> : null}
      {steps.map((step, index) => (
        <View key={`${step.processName}-${index}`} style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
          <Text style={{ color: theme.colors.onSurface, fontWeight: "800" }}>{step.processName || "Step"}</Text>
          {(step.ingredients || []).map((ing, ingIndex) => (
            ing.uncertain ? (
              <View key={ingIndex} style={styles.ingRow}>
                <TextInput mode="outlined" label="Qty" value={String(ing.quantityText || "")} onChangeText={(value) => setSteps((current) => current.map((item, stepIndex) => stepIndex === index ? { ...item, ingredients: item.ingredients.map((row, i) => i === ingIndex ? { ...row, quantityText: value } : row) } : item))} style={styles.qtyField} />
                <TextInput mode="outlined" label="Unit" value={ing.unit || ""} onChangeText={(value) => setSteps((current) => current.map((item, stepIndex) => stepIndex === index ? { ...item, ingredients: item.ingredients.map((row, i) => i === ingIndex ? { ...row, unit: value } : row) } : item))} style={styles.unitField} />
                <TextInput mode="outlined" label="Colorant" value={ing.name || ""} onChangeText={(value) => setSteps((current) => current.map((item, stepIndex) => stepIndex === index ? { ...item, ingredients: item.ingredients.map((row, i) => i === ingIndex ? { ...row, name: value, uncertain: false } : row) } : item))} style={styles.nameField} />
              </View>
            ) : (
              <Text key={ingIndex} style={{ color: theme.colors.onSurface }}>
                {[ing.quantityText, ing.unit, ing.name].filter(Boolean).join(" ")}
              </Text>
            )
          ))}
        </View>
      ))}
      <TextInput mode="outlined" label="Note for the sheet" value={note} onChangeText={setNote} multiline style={{ marginTop: 8 }} />
      <TextInput mode="outlined" label="Custom stain" value={query} onChangeText={setQuery} style={{ marginTop: 8 }} />
      {hits.map((row) => {
        const selected = chosen?.id === row.id;
        return (
          <Pressable key={row.id} onPress={() => setChosen(row)} style={[styles.card, { borderColor: selected ? "#1976d2" : theme.colors.outlineVariant }]}>
            <Text style={{ color: theme.colors.onSurface, fontWeight: "800" }}>{row.formulaNumber}</Text>
            {row.colorName ? <Text style={{ color: theme.colors.onSurfaceVariant }}>{row.colorName}</Text> : null}
          </Pressable>
        );
      })}
      <View style={styles.toolbar}>
        <AppButton mode="outlined" onPress={onCancel}>Cancel</AppButton>
        <AppButton mode="contained" disabled={!chosen || busy} loading={busy} onPress={addToStain}>
          {chosen ? `Add to ${chosen.formulaNumber}` : "Choose a stain"}
        </AppButton>
      </View>
    </ScrollView>
  );
}

export default function StainFormulasScreen({
  userName = "",
  isAdmin = false,
  embeddedInShell = false,
  onBack,
  formRefreshKey = 0,
  initialFormulaId = null,
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [classification, setClassification] = useState("custom");
  const [species, setSpecies] = useState("");
  const [woodMenu, setWoodMenu] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [sortPick, setSortPick] = useState(null);
  const [sortDir, setSortDir] = useState("down");
  const sort = sortPick
    ? (sortDir === "up" ? `${sortPick}-up` : sortPick)
    : defaultSort(classification);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(initialFormulaId || null);
  const [importing, setImporting] = useState(false);
  const [composer, setComposer] = useState(null);
  const hasLoaded = useRef(false);
  const listCache = useRef(new Map());
  const refreshSeen = useRef(formRefreshKey);
  const requestSeq = useRef(0);
  const moreLock = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageTick, setPageTick] = useState(0);
  const [listZoom, setListZoom] = useState(null);
  const speciesFilter = advanced ? species : "";

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const listKey = useCallback(
    (kind, kindSort = sort) => `${debouncedQuery}|${kind}|${speciesFilter}|${kindSort}`,
    [debouncedQuery, speciesFilter, sort],
  );

  const showCached = useCallback((kind, kindSort = sort) => {
    const cached = listCache.current.get(listKey(kind, kindSort));
    if (!cached) return false;
    setRows(cached.formulas);
    setTotal(cached.total);
    hasLoaded.current = true;
    return true;
  }, [listKey]);

  const load = useCallback(async (force = false) => {
    const seq = ++requestSeq.current;
    const key = listKey(classification);
    const cached = showCached(classification);
    if (cached && !force) {
      setLoading(false);
      return;
    }
    if (!cached && !hasLoaded.current) setLoading(true);
    try {
      const data = await StainFormulaService.list({
        q: debouncedQuery,
        classification,
        species: speciesFilter,
        sort,
        limit: FORMULA_PAGE_SIZE,
        offset: 0,
      });
      const next = { formulas: data.formulas || [], total: data.total || 0 };
      listCache.current.set(key, next);
      if (seq !== requestSeq.current) return;
      setRows(next.formulas);
      setTotal(next.total);
      hasLoaded.current = true;
    } catch (error) {
      if (seq !== requestSeq.current) return;
      showToast({
        type: "error",
        title: "Could not load formulas",
        message: error.message || "Sign in again if this keeps happening.",
      });
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [classification, debouncedQuery, listKey, showCached, sort, speciesFilter]);

  useEffect(() => {
    const others = ["custom", "standard", "paint"].filter((kind) => kind !== classification);
    let cancelled = false;
    others.forEach((kind) => {
      const kindSort = defaultSort(kind);
      const key = listKey(kind, kindSort);
      if (listCache.current.has(key)) return;
      StainFormulaService.list({
        q: debouncedQuery,
        classification: kind,
        species: speciesFilter,
        sort: kindSort,
        limit: FORMULA_PAGE_SIZE,
        offset: 0,
      })
        .then((data) => {
          if (cancelled) return;
          listCache.current.set(key, { formulas: data.formulas || [], total: data.total || 0 });
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [classification, debouncedQuery, listKey, sort, speciesFilter]);

  const loadMore = useCallback(async () => {
    if (moreLock.current) return;
    const key = listKey(classification);
    const cached = listCache.current.get(key);
    const have = cached?.formulas?.length || 0;
    const all = cached?.total || 0;
    if (!have || have >= all) return;
    moreLock.current = true;
    setLoadingMore(true);
    const seq = requestSeq.current;
    try {
      const data = await StainFormulaService.list({
        q: debouncedQuery,
        classification,
        species: speciesFilter,
        sort,
        limit: FORMULA_PAGE_SIZE,
        offset: have,
      });
      if (seq !== requestSeq.current) return;
      const seen = new Set((cached.formulas || []).map((row) => row.id));
      const extra = (data.formulas || []).filter((row) => row?.id && !seen.has(row.id));
      const merged = (cached.formulas || []).concat(extra);
      const nextTotal = data.total || all;
      listCache.current.set(key, { formulas: merged, total: nextTotal });
      setRows(merged);
      setTotal(nextTotal);
      if (extra.length) setPageTick((n) => n + 1);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      showToast({
        type: "error",
        title: "Could not load formulas",
        message: error.message || "Sign in again if this keeps happening.",
      });
    } finally {
      moreLock.current = false;
      setLoadingMore(false);
    }
  }, [classification, debouncedQuery, listKey, sort, speciesFilter]);

  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (initialFormulaId) setSelectedId(initialFormulaId);
  }, [initialFormulaId]);

  useEffect(() => {
    if (refreshSeen.current === formRefreshKey) return;
    refreshSeen.current = formRefreshKey;
    listCache.current.clear();
    load(true);
  }, [formRefreshKey, load]);

  const asComposer = (item, index) => {
    const fromName = (String(item?.filename || "").match(/(\d{3,6})/) || [])[1] || "";
    const draft = item?.draft || { ...blankDraft(), formulaNumber: fromName };
    return {
      token: `${item?.filename || "formula"}-${index}-${Date.now()}`,
      draft,
      warnings: item?.warnings || [],
      filename: item?.filename || "",
      sourceBase64: item?.sourceBase64 || "",
      images: item?.images || [],
      duplicate: !!item?.duplicate,
    };
  };

  const importFiles = async (picked) => {
    const files = Array.isArray(picked)
      ? picked
      : await pickFiles(
          ".xlsx,.xlsm,.xls,.docx,.pdf,.png,.jpg,.jpeg,.zip",
          true,
        );
    if (!files.length) return;
    setImporting(true);
    try {
      const collected = [];
      for (const file of files) {
        const result = await StainFormulaService.importFile(file);
        collected.push(...(result.results || []));
      }
      if (!collected.length) {
        showToast({ type: "error", title: "Import failed", message: "Nothing was read from that file." });
        return;
      }
      const seen = new Set();
      const queued = collected.map((item) => {
        const number = String(item?.draft?.formulaNumber || "").trim();
        const key = number.toLowerCase();
        if (item?.duplicate) return item;
        if (key && seen.has(key)) {
          return {
            ...item,
            duplicate: true,
            warnings: [`${number} is already in this upload. Reject it to continue with the next file.`],
          };
        }
        if (key) seen.add(key);
        return item;
      });
      const [first, ...rest] = queued.map((item, index) => (
        item.adjustment
          ? {
              adjustment: true,
              token: `adjust-${item.filename || "photo"}-${index}-${Date.now()}`,
              steps: item.draft?.steps || [],
              note: item.note || "",
              suggestedNumber: item.suggestedNumber || item.draft?.formulaNumber || "",
              filename: item.filename || "",
              sourceBase64: item.sourceBase64 || "",
              images: item.images || [],
              warnings: item.warnings || [],
            }
          : asComposer(item, index)
      ));
      setSelectedId(null);
      setComposer({ ...first, queue: rest });
    } catch (error) {
      showToast({ type: "error", title: "Import failed", message: error.message });
    } finally {
      setImporting(false);
    }
  };

  if (composer?.adjustment) {
    return (
      <AdjustmentImport
        key={composer.token}
        seed={composer}
        theme={theme}
        onCancel={() => {
          const queue = composer.queue || [];
          if (queue.length) {
            const [next, ...rest] = queue;
            setComposer({ ...next, queue: rest });
            return;
          }
          setComposer(null);
        }}
        onDone={(formula) => {
          const queue = composer.queue || [];
          if (queue.length) {
            const [next, ...rest] = queue;
            setComposer({ ...next, queue: rest });
            return;
          }
          setComposer(null);
          if (formula?.id) setSelectedId(formula.id);
          listCache.current.clear();
          load(true);
        }}
      />
    );
  }

  if (composer) {
    return (
      <FormulaDetail
        key={composer.token}
        id={null}
        seed={composer}
        isAdmin={isAdmin}
        userName={userName}
        wide={wide}
        theme={theme}
        embeddedInShell={embeddedInShell}
        onBack={() => setComposer(null)}
        onReject={() => {
          const queue = composer.queue || [];
          if (queue.length) {
            const [next, ...rest] = queue;
            setComposer({ ...next, queue: rest });
            return;
          }
          setComposer(null);
          listCache.current.clear();
          load(true);
        }}
        onOpen={setSelectedId}
        onCreated={(formula) => {
          const queue = composer.queue || [];
          if (queue.length) {
            const [next, ...rest] = queue;
            setComposer({ ...next, queue: rest });
            return;
          }
          setComposer(null);
          if (formula?.id) setSelectedId(formula.id);
          listCache.current.clear();
          load(true);
        }}
      />
    );
  }

  if (selectedId) {
    return (
      <FormulaDetail
        id={selectedId}
        isAdmin={isAdmin}
        userName={userName}
        wide={wide}
        theme={theme}
        embeddedInShell={embeddedInShell}
        onBack={() => {
          setSelectedId(null);
          listCache.current.clear();
          load(true);
        }}
        onOpen={setSelectedId}
        onDuplicate={(next) => {
          setSelectedId(null);
          setComposer(next);
        }}
      />
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      {!embeddedInShell ? <PageHeader title="Formulas" onBack={onBack} /> : null}
      <ScrollView
        contentContainerStyle={styles.page}
        scrollEventThrottle={200}
        onScroll={(event) => {
          if (Platform.OS === "web") return;
          const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
          const remaining = contentSize.height - layoutMeasurement.height - contentOffset.y;
          if (remaining < 280) loadMoreRef.current();
        }}
      >
        <Text style={[styles.lead, { color: theme.colors.onSurfaceVariant }]}>
          {total} formula{total === 1 ? "" : "s"}
        </Text>
        <TextInput
          mode="outlined"
          placeholder="Search Formulas"
          value={query}
          onChangeText={setQuery}
          style={styles.search}
          autoCorrect={false}
        />
        <SegmentedButtons
          value={classification}
          onValueChange={(value) => {
            const nextSort = defaultSort(value);
            setSortPick(null);
            setSortDir("down");
            showCached(value, nextSort);
            setClassification(value);
          }}
          style={styles.gap}
          buttons={[
            { value: "custom", label: "Custom Stain" },
            { value: "standard", label: "Standard Stain" },
            { value: "paint", label: "Paint Processes" },
          ]}
        />
        <AppButton compact mode="text" onPress={() => setAdvanced((open) => !open)}>
          {advanced ? "Hide Advanced Search" : "Advanced Search"}
        </AppButton>
        {advanced ? (
          <View style={styles.filterRow}>
            <Menu
              visible={woodMenu}
              onDismiss={() => setWoodMenu(false)}
              anchor={
                <Pressable
                  onPress={() => setWoodMenu(true)}
                  style={[
                    styles.woodMenu,
                    {
                      borderColor: theme.colors.outlineVariant,
                      backgroundColor: theme.dark ? "rgba(255,255,255,0.04)" : "rgba(15,22,36,0.04)",
                    },
                  ]}
                >
                  <Text style={{ color: theme.colors.onSurface, fontWeight: "600" }}>{species || "Any Wood"}</Text>
                  <Text style={{ color: theme.colors.onSurfaceVariant, marginLeft: 8 }}>▾</Text>
                </Pressable>
              }
            >
              <Menu.Item
                title="Any Wood"
                onPress={() => {
                  setSpecies("");
                  setWoodMenu(false);
                }}
              />
              {SPECIES.map((name) => (
                <Menu.Item
                  key={name}
                  title={name}
                  onPress={() => {
                    setSpecies(name);
                    setWoodMenu(false);
                  }}
                />
              ))}
            </Menu>
            <View style={styles.chips}>
              {[
                ["newest", "Newest"],
                ["alpha", "A–Z"],
                ["updated", "Updated"],
              ].map(([key, label]) => (
                <AppButton
                  key={key}
                  compact
                  mode={sortPick === key ? "contained" : "outlined"}
                  onPress={() => {
                    if (sortPick !== key) {
                      setSortPick(key);
                      setSortDir("down");
                      return;
                    }
                    if (sortDir === "down") {
                      setSortDir("up");
                      return;
                    }
                    setSortPick(null);
                    setSortDir("down");
                  }}
                >
                  {sortPick === key ? `${label} ${sortDir === "down" ? "↓" : "↑"}` : label}
                </AppButton>
              ))}
            </View>
          </View>
        ) : null}
        {isAdmin ? (
          <View style={styles.toolbar}>
            <AppButton
              mode="contained"
              icon="plus"
              onPress={() => setComposer({
                token: `new-${Date.now()}`,
                draft: blankDraft(),
                warnings: [],
                filename: "",
                sourceBase64: "",
                queue: [],
              })}
            >
              Add Formula
            </AppButton>
            <AppButton mode="outlined" icon="upload" loading={importing} onPress={importFiles}>
              Import Formulas
            </AppButton>
          </View>
        ) : null}
        {loading && rows.length === 0 ? <SkeletonRows kind="inventory" count={5}/> : null}
        {!loading && rows.length === 0 ? <AppEmptyState title="No formulas match." /> : null}
        <View style={wide ? styles.grid : null}>
          {rows.map((row) => (
            <View
              key={row.id}
              style={[
                styles.card,
                styles.listCard,
                wide ? styles.gridCard : null,
                {
                  borderColor: theme.colors.outlineVariant,
                  backgroundColor: theme.dark
                    ? nestedSurfaceColor(theme)
                    : theme.colors.surfaceContainerHighest,
                },
              ]}
            >
              <Pressable
                onPress={() => setSelectedId(row.id)}
                style={{ flex: 1, paddingRight: 8 }}
              >
                <Text style={{ color: theme.colors.onSurface, fontWeight: "800", fontSize: 28, lineHeight: 32 }}>
                  {row.formulaNumber || row.colorName || "—"}
                </Text>
                {row.colorName && row.colorName.toLowerCase() !== String(row.formulaNumber || "").trim().toLowerCase() ? (
                  <Text style={{ color: theme.dark ? "#9aa4b2" : "#8b939e", fontStyle: "italic", marginTop: 2 }}>{row.colorName}</Text>
                ) : null}
                <Text style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
                  {classificationLabel(row.classification)}
                  {row.woodSpecies ? ` · ${row.woodSpecies}` : ""}
                  {row.woodType ? ` · ${woodLabel(row.woodType)}` : ""}
                  {row.jobNumber ? ` · Job ${row.jobNumber}` : ""}
                </Text>
                {row.reviewStatus === "pending" ? (
                  <Text style={{ color: "#e07a00", fontWeight: "800", marginTop: 4 }}>Pending</Text>
                ) : row.reviewStatus === "needs_review" ? (
                  <Text style={{ color: theme.colors.error, marginTop: 4 }}>Needs Review</Text>
                ) : null}
              </Pressable>
              <FormulaThumb
                formulaId={row.id}
                imageId={row.primaryImageId}
                onPress={async () => {
                  try {
                    const uri = await StainFormulaService.fetchImageUrl(
                      row.id,
                      row.primaryImageId,
                    );
                    setListZoom({
                      uri,
                      title: row.formulaNumber || row.colorName || "Formula",
                    });
                  } catch {
                    /* keep list usable if the full photo fails */
                  }
                }}
              />
            </View>
          ))}
        </View>
        {rows.length > 0 && rows.length < total ? (
          <FormulaListSentinel
            key={`${classification}|${debouncedQuery}|${speciesFilter}|${sort}|${pageTick}`}
            active
            pageTick={pageTick}
            onReach={() => loadMoreRef.current()}
          />
        ) : null}
        {loadingMore ? <SkeletonRows kind="inventory" count={1}/> : null}
      </ScrollView>
      <Modal visible={!!listZoom} transparent animationType="fade" onRequestClose={() => setListZoom(null)}>
        <Pressable style={styles.lightbox} onPress={() => setListZoom(null)}>
          <View style={styles.lightboxFrame}>
            {listZoom?.uri ? (
              <Image source={{ uri: listZoom.uri }} style={styles.lightboxImg} resizeMode="contain" />
            ) : null}
            <View style={styles.lightboxBar}>
              <Text style={styles.lightboxBarText}>{listZoom?.title || ""}</Text>
            </View>
          </View>
          <Text style={{ color: "#fff", marginTop: 12 }}>Tap To Close</Text>
        </Pressable>
      </Modal>
      {importing ? (
        <View style={styles.busyCover}>
          <ActivityIndicator size="large" color="#fff" />
          <Text style={{ color: "#fff", marginTop: 12, fontWeight: "700" }}>Working</Text>
        </View>
      ) : null}
    </View>
  );
}

function FormulaListSentinel({ active, pageTick, onReach }) {
  const host = useRef(null);
  const onReachRef = useRef(onReach);
  onReachRef.current = onReach;

  useEffect(() => {
    if (!active || Platform.OS !== "web" || typeof IntersectionObserver === "undefined") return undefined;
    const el = host.current;
    if (!el || typeof el.getBoundingClientRect !== "function") return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onReachRef.current();
    }, { root: null, rootMargin: "240px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, pageTick]);

  return <View ref={host} style={{ height: 24 }} />;
}

function FormulaThumb({ formulaId, imageId, onPress }) {
  const [uri, setUri] = useState("");
  useEffect(() => {
    let cancelled = false;
    if (!imageId) return undefined;
    StainFormulaService.fetchThumbUrl(formulaId, imageId)
      .then((url) => {
        if (!cancelled) setUri(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [formulaId, imageId]);
  if (!imageId || !uri) return null;
  const img = (
    <Image
      source={{ uri }}
      style={styles.cardThumb}
      resizeMode="cover"
      pointerEvents="none"
    />
  );
  if (!onPress) return img;
  return (
    <Pressable
      onPress={() => onPress()}
      accessibilityRole="imagebutton"
      accessibilityLabel="View formula photo"
    >
      {img}
    </Pressable>
  );
}

function blankDraft() {
  return {
    formulaNumber: "",
    colorName: "",
    classification: "custom",
    materialForm: "unknown",
    woodSpecies: "",
    woodType: "",
    formulaDate: "",
    jobNumber: "",
    doorStyle: "",
    constructionStyle: "",
    sheen: "",
    developer: "",
    salesperson: "",
    specialNotes: "",
    reviewStatus: "approved",
    steps: [{ stepNumber: 1, processName: "", notes: "", ingredients: [] }],
  };
}

const HEADER_COLLAPSE = 140;

function FormulaDetail({ id, seed = null, isAdmin, userName, wide, theme, embeddedInShell, onBack, onReject, onOpen, onCreated, onDuplicate }) {
  const creating = id == null;
  const seedRef = useRef(seed);
  const [formula, setFormula] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(creating);
  const [draft, setDraft] = useState(null);
  const [photos, setPhotos] = useState({});
  const [noteBody, setNoteBody] = useState("");
  const [noteCategory, setNoteCategory] = useState("general");
  const [editingNote, setEditingNote] = useState(null);
  const [zoom, setZoom] = useState(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [openNotes, setOpenNotes] = useState({});
  const [busy, setBusy] = useState(false);
  const [colorantReview, setColorantReview] = useState(false);
  const [colorantEdits, setColorantEdits] = useState([]);
  const [copiedStep, setCopiedStep] = useState(null);
  const [dupOpen, setDupOpen] = useState(false);
  const [dupNumber, setDupNumber] = useState("");
  const [headerCompact, setHeaderCompact] = useState(false);
  const [titleColW, setTitleColW] = useState(0);
  const [titleW, setTitleW] = useState(0);
  const [descW, setDescW] = useState(0);
  const scrollY = useRef(new Animated.Value(0)).current;
  const titleCenterShift = useMemo(() => {
    const dest = Math.max(0, (titleColW - titleW) / 2);
    return scrollY.interpolate({
      inputRange: [0, HEADER_COLLAPSE * 0.35, HEADER_COLLAPSE],
      outputRange: [0, dest * 0.55, dest],
      extrapolate: "clamp",
    });
  }, [scrollY, titleColW, titleW]);
  const descCenterShift = useMemo(() => {
    const dest = Math.max(0, (titleColW - descW) / 2);
    return scrollY.interpolate({
      inputRange: [0, HEADER_COLLAPSE * 0.35, HEADER_COLLAPSE],
      outputRange: [0, dest * 0.55, dest],
      extrapolate: "clamp",
    });
  }, [scrollY, titleColW, descW]);
  const headerDescSize = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE],
        outputRange: [16, 11],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerDescLine = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE],
        outputRange: [22, 14],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerPhotoW = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE],
        outputRange: [96, 56],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerPhotoH = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE],
        outputRange: [72, 42],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerActionsOp = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE * 0.85],
        outputRange: [1, 0],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerActionsH = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE],
        outputRange: [112, 0],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerUploadOp = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE * 0.55],
        outputRange: [1, 0],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerUploadH = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, HEADER_COLLAPSE * 0.55],
        outputRange: [36, 0],
        extrapolate: "clamp",
      }),
    [scrollY],
  );
  const headerNavScale = useMemo(
    () =>
      wide
        ? 1
        : scrollY.interpolate({
            inputRange: [0, HEADER_COLLAPSE],
            outputRange: [1, 0.78],
            extrapolate: "clamp",
          }),
    [scrollY, wide],
  );

  useEffect(() => {
    scrollY.setValue(0);
    setHeaderCompact(false);
    setTitleColW(0);
    setTitleW(0);
    setDescW(0);
  }, [id, scrollY]);

  const runBusy = async (work) => {
    if (busy) return undefined;
    setBusy(true);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };

  const load = useCallback(async () => {
    if (creating) {
      const next = seedRef.current?.draft || blankDraft();
      setFormula({
        ...next,
        images: [],
        notes: [],
        revisions: [],
        family: [],
        linkedNumbers: [],
        warnings: seedRef.current?.warnings || [],
        reviewStatus: next.reviewStatus || "approved",
      });
      setDraft({ ...next, warnings: seedRef.current?.warnings || [] });
      const unknown = [];
      (next.steps || []).forEach((step, stepIndex) => {
        (step.ingredients || []).forEach((ing, ingIndex) => {
          if (!ing.uncertain) return;
          unknown.push({
            stepIndex,
            ingIndex,
            processName: step.processName || `Step ${step.stepNumber}`,
            quantityText: String(ing.quantityText || ""),
            unit: ing.unit || "",
            name: ing.name || "",
          });
        });
      });
      setColorantEdits(unknown);
      setColorantReview(unknown.length > 0);
      setEditing(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await StainFormulaService.get(id);
      setFormula(data);
      setDraft(data);
      const urls = {};
      for (const image of data.images || []) {
        try {
          urls[image.id] = await StainFormulaService.fetchImageUrl(id, image.id);
        } catch {
          urls[image.id] = "";
        }
      }
      setPhotos(urls);
    } catch (error) {
      showToast({ type: "error", title: "Could not open formula", message: error.message });
    } finally {
      setLoading(false);
    }
  }, [creating, id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    peekFormulaStep().then(setCopiedStep);
    return subscribeFormulaStepClipboard(setCopiedStep);
  }, []);

  useEffect(() => {
    if (!editing) {
      setOpenNotes({});
      return;
    }
    setOpenNotes((current) => {
      const next = { ...current };
      (draft?.steps || []).forEach((step, index) => {
        const text = [step.importantNotes, step.notes].filter(Boolean).join("").trim();
        if (text) next[index] = true;
      });
      return next;
    });
  }, [editing, draft]);

  const editFields = useMemo(
    () => [
      ["Formula Date", "formulaDate"],
      ["Job Number", "jobNumber"],
      ["Custom Number", "formulaNumber"],
      ["Species", "woodSpecies"],
      ["Door Style", "doorStyle"],
      ["Sheen", "sheen"],
      ["Color Description", "colorName"],
      ["Color Status", "colorStatus"],
      ["Developer", "developer"],
      ["Salesperson", "salesperson"],
    ],
    [],
  );
  const viewFields = useMemo(
    () => [
      ["Wood Type", "woodType"],
      ["Species", "woodSpecies"],
      ["Sheen", "sheen"],
      ["Door Style", "doorStyle"],
      ["Color Description", "colorName"],
      ["Job Number", "jobNumber"],
      ["Developer", "developer"],
      ["Color Status", "colorStatus"],
      ["Salesperson", "salesperson"],
    ],
    [],
  );

  const save = async (reviewStatus) => {
    if (busy) return;
    setBusy(true);
    try {
      if (creating && seedRef.current?.duplicate) {
        showToast({
          type: "error",
          title: "Duplicate formula",
          message: (seedRef.current.warnings || [])[0] || "This formula is already in the library. Reject it to continue.",
          duration: 7000,
        });
        return;
      }
      const steps = pruneBlankSteps(draft.steps);
      if (creating) {
        const saved = await StainFormulaService.create({
          ...draft,
          steps,
          reviewStatus: reviewStatus || draft.reviewStatus || "needs_review",
          warnings: (draft.warnings || []).map((item) => String(item || "").trim()).filter(Boolean),
          sourceFile: seedRef.current?.sourceBase64
            ? { filename: seedRef.current.filename, dataBase64: seedRef.current.sourceBase64 }
            : undefined,
        });
        showToast({ title: "Formula saved", message: saved.formula?.formulaNumber || "Saved" });
        if (onCreated) onCreated(saved.formula);
        return;
      }
      const saved = await StainFormulaService.update(id, {
        ...draft,
        steps,
        reviewStatus: reviewStatus || draft.reviewStatus,
        warnings: (draft.warnings || []).map((item) => String(item || "").trim()).filter(Boolean),
      });
      setFormula(saved.formula);
      setDraft(saved.formula);
      setEditing(false);
      showToast({ title: "Saved", message: "Previous steps were kept in revision history." });
    } catch (error) {
      showToast({ type: "error", title: "Save failed", message: error.message });
    } finally {
      setBusy(false);
    }
  };

  const patchStep = (stepIndex, patch) => {
    setDraft((current) => ({
      ...current,
      steps: (current.steps || []).map((step, index) => (index === stepIndex ? { ...step, ...patch } : step)),
    }));
  };

  const patchIngredient = (stepIndex, ingIndex, patch) => {
    setDraft((current) => ({
      ...current,
      steps: (current.steps || []).map((step, index) => {
        if (index !== stepIndex) return step;
        return {
          ...step,
          ingredients: (step.ingredients || []).map((ing, i) => (i === ingIndex ? { ...ing, ...patch } : ing)),
        };
      }),
    }));
  };

  const moveStep = (from, to) => {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return;
    setDraft((current) => {
      const steps = [...(current.steps || [])];
      if (from < 0 || to < 0 || from >= steps.length || to >= steps.length) return current;
      const [item] = steps.splice(from, 1);
      steps.splice(to, 0, item);
      return { ...current, steps: renumberSteps(steps) };
    });
  };

  const removeStep = async (stepIndex) => {
    const step = (draft?.steps || [])[stepIndex];
    if (!step) return;
    if (!isStepBlank(step)) {
      const label = step.processName || `Step ${step.stepNumber || stepIndex + 1}`;
      const ok = await confirmAction(
        "Delete step",
        `Remove ${label} from this formula?`,
        { confirmLabel: "Delete", destructive: true },
      );
      if (!ok) return;
    }
    setDraft((current) => {
      const steps = [...(current.steps || [])];
      if (stepIndex < 0 || stepIndex >= steps.length) return current;
      steps.splice(stepIndex, 1);
      return { ...current, steps: renumberSteps(steps) };
    });
  };

  const copyStep = async (step) => {
    try {
      const saved = await copyFormulaStep(step);
      setCopiedStep(saved);
      showToast({
        title: "Step copied",
        message: saved.processName
          ? `${saved.processName} is ready to paste into another formula.`
          : "Paste this step into another formula.",
      });
    } catch (error) {
      showToast({ type: "error", title: "Could not copy", message: error.message });
    }
  };

  const pasteStep = async () => {
    const step = copiedStep || (await peekFormulaStep());
    if (!step) {
      showToast({ title: "Nothing copied", message: "Copy a dye or other step first." });
      return;
    }
    if (!editing) setEditing(true);
    setDraft((current) => ({
      ...current,
      steps: renumberSteps([
        ...(current.steps || []),
        {
          ...step,
          ingredients: (step.ingredients || []).map((ing) => ({ ...ing })),
        },
      ]),
    }));
    showToast({
      title: "Step pasted",
      message: step.processName
        ? `${step.processName} was added at the end. Use the arrows to move it.`
        : "Added at the end. Use the arrows to move it.",
    });
  };

  const confirmDuplicate = () => {
    const number = dupNumber.trim();
    if (!number) {
      showToast({
        type: "error",
        title: "Custom number required",
        message: "Enter the new formula number.",
      });
      return;
    }
    const source = formula || draft;
    const steps = (source.steps || []).map((step) => ({
      processName: step.processName || "",
      notes: "",
      important: !!step.important,
      importantNotes: step.importantNotes || "",
      ingredients: (step.ingredients || []).map((ing) => ({
        name: ing.name || "",
        quantityText: ing.quantityText || "",
        unit: ing.unit || "",
        rawLine: ing.rawLine || "",
        important: !!ing.important,
      })),
    }));
    setDupOpen(false);
    onDuplicate?.({
      token: `dup-${Date.now()}`,
      copiedFrom: source.formulaNumber || source.colorName,
      draft: {
        ...blankDraft(),
        formulaNumber: number,
        colorName: source.colorName || "",
        woodSpecies: source.woodSpecies || "",
        woodType: source.woodType || "",
        materialForm: source.materialForm || source.woodType || "unknown",
        sheen: source.sheen || "",
        doorStyle: source.doorStyle || "",
        constructionStyle: source.constructionStyle || "",
        glaze: source.glaze || "",
        distressing: source.distressing || "",
        specialNotes: source.specialNotes || "",
        developer: source.developer || "",
        salesperson: source.salesperson || "",
        colorStatus: source.colorStatus || "",
        classification: "custom",
        reviewStatus: "approved",
        steps: steps.length ? steps : blankDraft().steps,
      },
    });
  };

  const uploadPhoto = async () => {
    const files = await pickFiles("image/png,image/jpeg", true);
    if (!files.length) return;
    await runBusy(async () => {
      const hasPhoto = (formula.images || []).length > 0;
      for (let index = 0; index < files.length; index += 1) {
        await StainFormulaService.addImage(id, {
          ...files[index],
          caption: "Reference photo",
          isPrimary: !hasPhoto && index === 0,
        });
      }
      await load();
    });
  };

  const deletePrimaryPhoto = async () => {
    const image =
      (formula?.images || []).find((item) => item.isPrimary) || (formula?.images || [])[0];
    if (!image?.id) return;
    const ok = await confirmAction("Delete picture", "Remove this picture from the formula?", {
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    await runBusy(async () => {
      await StainFormulaService.deleteImage(id, image.id);
      await load();
    });
  };

  const loadPdf = async () => StainFormulaService.fetchPdf(id);

  const saveDownload = async (blob, filename) => {
    if (Platform.OS === "web" && typeof document !== "undefined") {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }
    const base64 = await blobToBase64(blob);
    const uri = `${FileSystem.cacheDirectory}${filename}`;
    await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
    showToast({ title: "Saved", message: filename });
  };

  const downloadFormula = async (kind) => {
    setDownloadOpen(false);
    try {
      const loaded = kind === "excel"
        ? await StainFormulaService.fetchExcel(id)
        : await loadPdf();
      const headerName = String(loaded.filename || "").trim();
      const headerExt = (headerName.match(/\.([a-z0-9]+)$/i) || [])[1] || "";
      const ext = kind === "excel"
        ? (/^(xlsm|xlsx|xls)$/i.test(headerExt) ? headerExt.toLowerCase() : "xlsm")
        : "pdf";
      await saveDownload(loaded.blob, `${formulaColorCode(formula)}.${ext}`);
    } catch (error) {
      showToast({
        type: "error",
        title: kind === "excel" ? "Could not download Excel" : "Could not download PDF",
        message: error.message,
      });
    }
  };

  const emailPdf = async () => {
    try {
      const { blob } = await loadPdf();
      const filename = `${formulaColorCode(formula)}.pdf`;
      if (Platform.OS === "web" && typeof document !== "undefined") {
        const file = new File([blob], filename, { type: "application/pdf" });
        if (typeof navigator !== "undefined" && navigator.share) {
          const payload = { files: [file] };
          if (!navigator.canShare || navigator.canShare(payload)) {
            await navigator.share(payload);
            return;
          }
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        await MailComposer.composeAsync({ subject: "", body: "" });
        return;
      }
      const base64 = await blobToBase64(blob);
      const uri = `${FileSystem.cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
      let attachUri = uri;
      if (Platform.OS === "android") {
        try {
          attachUri = await FileSystem.getContentUriAsync(uri);
        } catch {
          attachUri = uri;
        }
      }
      const available = await MailComposer.isAvailableAsync();
      if (!available) {
        showToast({ type: "error", title: "Mail is not available", message: "The PDF was saved on this device." });
        return;
      }
      await MailComposer.composeAsync({ subject: "", body: "", attachments: [attachUri] });
    } catch (error) {
      if (error?.name === "AbortError") return;
      showToast({ type: "error", title: "Could not email formula", message: error.message });
    }
  };

  const addNote = async () => {
    if (creating) {
      showToast({ title: "Save the formula first", message: "Notes can be added after it is saved." });
      return;
    }
    if (!noteBody.trim()) return;
    await runBusy(async () => {
      await StainFormulaService.addNote(id, { body: noteBody.trim(), category: noteCategory, critical: noteCategory === "adhesion" || noteCategory === "quality" });
      setNoteBody("");
      await load();
    });
  };

  if (loading || !formula || !draft) {
    return (
      <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
        <SkeletonRows kind="card" style={{padding:16}}/>
      </View>
    );
  }

  const model = editing ? draft : formula;
  const colorTitle = model.formulaNumber || model.colorName || "—";
  const colorSubtitle = model.colorName && model.colorName.toLowerCase() !== String(model.formulaNumber || "").trim().toLowerCase()
    ? model.colorName
    : "";
  const primaryImage = (formula.images || []).find((image) => image.isPrimary) || (formula.images || [])[0] || null;
  const extraImages = (formula.images || []).filter((image) => image.id !== primaryImage?.id);
  const seedImages = creating ? (seedRef.current?.images || []) : [];
  const seedImage = seedImages[0] || null;
  const headerPhotoUri = primaryImage && photos[primaryImage.id]
    ? photos[primaryImage.id]
    : seedImage?.dataBase64
      ? `data:${seedImage.mime || "image/jpeg"};base64,${seedImage.dataBase64}`
      : "";
  const extraSeedImages = headerPhotoUri ? seedImages.slice(1) : seedImages;

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      {!embeddedInShell ? null : null}
      <View
        style={[
          styles.stickyTitle,
          { backgroundColor: theme.colors.background, borderBottomColor: theme.colors.outlineVariant },
        ]}
      >
        <View style={styles.headerTopRow}>
          <Animated.View
            style={[
              styles.headerNavBack,
              { transform: [{ scale: headerNavScale }] },
            ]}
          >
            <AppButton compact mode="text" icon="arrow-left" onPress={onBack} style={styles.backLine}>Back To Search</AppButton>
          </Animated.View>
          {isAdmin && !(creating && seedRef.current?.duplicate) ? (
            <Animated.View
              style={[
                styles.headerNavEdit,
                { transform: [{ scale: headerNavScale }] },
              ]}
            >
              <IconButton
                icon={editing ? "content-save" : "pencil-outline"}
                size={22}
                mode={editing ? "contained" : undefined}
                containerColor={editing ? colors.brand.buttonFill : undefined}
                iconColor={editing ? colors.brand.onButton : theme.colors.onSurface}
                onPress={() => (editing ? save() : setEditing(true))}
                accessibilityLabel={editing ? "Save formula" : "Edit formula"}
                style={styles.headerEditIcon}
              />
            </Animated.View>
          ) : null}
        </View>
        <View style={styles.stickyTitleRow}>
          <View
            style={styles.headerCenter}
            onLayout={(event) => {
              const next = Math.round(event.nativeEvent.layout.width);
              setTitleColW((prev) => (prev === next ? prev : next));
            }}
          >
            <Animated.View
              style={[styles.headerTitleSlide, { transform: [{ translateX: titleCenterShift }] }]}
              onLayout={(event) => {
                const next = Math.round(event.nativeEvent.layout.width);
                setTitleW((prev) => (prev === next ? prev : next));
              }}
            >
              <Text style={[styles.title, { color: theme.colors.onSurface }]}>
                {colorTitle}
              </Text>
            </Animated.View>
            {colorSubtitle ? (
              <Animated.View
                style={[styles.headerTitleSlide, { transform: [{ translateX: descCenterShift }] }]}
                onLayout={(event) => {
                  const next = Math.round(event.nativeEvent.layout.width);
                  setDescW((prev) => (prev === next ? prev : next));
                }}
              >
                <Animated.Text
                  style={[
                    styles.headerDescription,
                    {
                      color: theme.dark ? "#9aa4b2" : "#8b939e",
                      fontSize: headerDescSize,
                      lineHeight: headerDescLine,
                    },
                  ]}
                >
                  {colorSubtitle}
                </Animated.Text>
              </Animated.View>
            ) : null}
          </View>
          <View style={styles.headerPhotoSlot}>
            <Animated.View
              style={[
                styles.headerPhotoBox,
                { width: headerPhotoW, height: headerPhotoH },
              ]}
            >
              {headerPhotoUri ? (
                <Pressable
                  onPress={() => setZoom(headerPhotoUri)}
                  style={styles.headerPhotoFill}
                  accessibilityRole="imagebutton"
                  accessibilityLabel="View formula photo"
                >
                  <Animated.Image
                    source={{ uri: headerPhotoUri }}
                    style={{ width: headerPhotoW, height: headerPhotoH }}
                    resizeMode="cover"
                  />
                </Pressable>
              ) : (
                <Pressable
                  onPress={isAdmin && !creating ? uploadPhoto : undefined}
                  disabled={!isAdmin || creating}
                  style={[
                    styles.headerPhotoFill,
                    styles.headerPhotoEmpty,
                    {
                      borderColor: theme.colors.outlineVariant,
                      backgroundColor: theme.dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
                    },
                    Platform.OS === "web" && isAdmin && !creating ? { cursor: "pointer" } : null,
                  ]}
                  accessibilityRole={isAdmin && !creating ? "button" : "image"}
                  accessibilityLabel={isAdmin && !creating ? "Upload photo" : "No formula photo"}
                />
              )}
            </Animated.View>
            {isAdmin && !creating ? (
              <Animated.View
                style={[
                  styles.headerPhotoActions,
                  { opacity: headerUploadOp, maxHeight: headerUploadH, overflow: "hidden" },
                ]}
                pointerEvents={headerCompact ? "none" : "auto"}
              >
                <IconButton
                  icon="image-plus"
                  size={18}
                  onPress={uploadPhoto}
                  accessibilityLabel="Upload photo"
                  style={styles.headerPhotoIcon}
                />
                {primaryImage ? (
                  <IconButton
                    icon="delete-outline"
                    size={18}
                    onPress={deletePrimaryPhoto}
                    accessibilityLabel="Delete photo"
                    style={styles.headerPhotoIcon}
                  />
                ) : null}
              </Animated.View>
            ) : null}
          </View>
        </View>
        <Animated.View
          style={[styles.headerActionsFade, { opacity: headerActionsOp, maxHeight: headerActionsH }]}
          pointerEvents={headerCompact ? "none" : "auto"}
        >
          <View style={styles.headerActions}>
            {id ? <AppButton compact mode="outlined" onPress={emailPdf}>Share Formula</AppButton> : null}
            {isAdmin && id ? (
              <AppButton compact mode="outlined" icon="download" onPress={() => setDownloadOpen(true)}>
                Download
              </AppButton>
            ) : null}
            {isAdmin && id && onDuplicate ? (
              <AppButton compact mode="outlined" icon="content-copy" onPress={() => { setDupNumber(""); setDupOpen(true); }}>
                Duplicate
              </AppButton>
            ) : null}
            {isAdmin && formula.reviewStatus !== "approved" && !(creating && seedRef.current?.duplicate) ? (
              <AppButton compact mode="contained" onPress={() => save("approved")}>
                Approve
              </AppButton>
            ) : null}
          </View>
        </Animated.View>
      </View>
      <ScrollView
        key={id || "new"}
        style={styles.headerScroll}
        contentContainerStyle={styles.page}
        scrollEventThrottle={16}
        onScroll={(event) => {
          const y = event.nativeEvent.contentOffset?.y || 0;
          scrollY.setValue(y);
          setHeaderCompact(y > HEADER_COLLAPSE * 0.7);
        }}
      >
        {extraSeedImages.length || extraImages.length ? (
          <View style={styles.chips}>
            {extraSeedImages.map((image, index) => (
              <View key={`excel-${index}`} style={styles.photo}>
                <Image source={{ uri: `data:${image.mime || "image/jpeg"};base64,${image.dataBase64}` }} style={styles.photoImg} resizeMode="cover" />
                <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>From Excel</Text>
              </View>
            ))}
            {extraImages.map((image) => (
              <View key={image.id} style={styles.photo}>
                {photos[image.id] ? (
                  <Pressable onPress={() => setZoom(photos[image.id])}>
                    <Image source={{ uri: photos[image.id] }} style={styles.photoImg} resizeMode="cover" />
                  </Pressable>
                ) : (
                  <Text style={{ color: theme.colors.onSurfaceVariant }}>No Preview</Text>
                )}
                {isAdmin ? (
                  <View style={styles.toolbar}>
                    <AppButton
                      compact
                      mode="text"
                      onPress={async () => {
                        const saved = await runBusy(() => StainFormulaService.setPrimaryImage(id, image.id));
                        if (!saved) return;
                        setFormula(saved);
                        setDraft(saved);
                      }}
                    >
                      Use As Main
                    </AppButton>
                    <AppButton
                      compact
                      mode="text"
                      onPress={async () => {
                        const ok = await confirmAction("Delete picture", "Remove this picture from the formula?", { confirmLabel: "Delete", destructive: true });
                        if (!ok) return;
                        await runBusy(async () => {
                          await StainFormulaService.deleteImage(id, image.id);
                          await load();
                        });
                      }}
                    >
                      Remove
                    </AppButton>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {creating && onReject ? <AppButton mode="outlined" onPress={onReject}>Reject</AppButton> : null}
        <Text style={{ color: model.reviewStatus === "pending" ? "#e07a00" : model.reviewStatus === "needs_review" ? theme.colors.error : theme.colors.onSurfaceVariant, fontWeight: model.reviewStatus === "pending" ? "800" : "400" }}>
          {model.reviewStatus === "pending" ? "Pending · " : model.reviewStatus === "needs_review" ? "Needs Review · " : ""}
          {classificationLabel(model.classification)}
        </Text>
        {creating && seedRef.current?.copiedFrom ? (
          <Text style={{ color: theme.colors.primary, fontWeight: "700", marginTop: 6 }}>
            Copied from {seedRef.current.copiedFrom}. Change the wood if needed, then save.
          </Text>
        ) : null}
        {editing && isAdmin ? (
          <AppButton
            compact
            mode={draft.reviewStatus === "pending" ? "contained" : "outlined"}
            buttonColor={draft.reviewStatus === "pending" ? "#e07a00" : undefined}
            textColor={draft.reviewStatus === "pending" ? "#fff" : "#e07a00"}
            onPress={() => setDraft((current) => ({
              ...current,
              reviewStatus: current.reviewStatus === "pending" ? "approved" : "pending",
            }))}
            style={styles.backLine}
          >
            {draft.reviewStatus === "pending" ? "Pending" : "Mark Pending"}
          </AppButton>
        ) : null}
        {editing && isAdmin ? (
          (draft.warnings || []).map((warning, index) => (
            <TextInput
              key={`warning-${index}`}
              mode="outlined"
              label="Photo note"
              value={warning}
              onChangeText={(value) => setDraft((current) => {
                const warnings = [...(current.warnings || [])];
                warnings[index] = value;
                return { ...current, warnings };
              })}
              multiline
              style={{ marginTop: 6 }}
            />
          ))
        ) : (
          (formula.warnings || []).map((warning) => (
            <Text key={warning} style={{ color: seedRef.current?.duplicate ? theme.colors.error : theme.colors.onSurfaceVariant, marginTop: 6 }}>{warning}</Text>
          ))
        )}
        <Text style={[styles.metaStamp, { color: mutedTextColor(theme) }]}>
          Original Date {formatDate(formula.formulaDate) || "—"} · Updated {formatWhen(formula.updatedAt)}
          {formula.updatedBy ? ` by ${displayUserName(formula.updatedBy)}` : ""}
        </Text>
        {editing ? (
          <View style={styles.metaGrid}>
            {editFields.slice(0, 3).map(([label, key]) => (
              <TextInput key={key} mode="outlined" dense label={label} value={key === "formulaDate" ? formatDate(draft[key]) : String(draft[key] || "")} onChangeText={(v) => setDraft({ ...draft, [key]: v })} style={styles.field} />
            ))}
            <View style={styles.field}>
              <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 6 }}>Wood Type</Text>
              <SegmentedButtons
                value={draft.woodType === "solid" || draft.woodType === "veneer" ? draft.woodType : ""}
                onValueChange={(value) => setDraft({ ...draft, woodType: value, materialForm: value })}
                buttons={[
                  { value: "solid", label: "Solid" },
                  { value: "veneer", label: "Veneer" },
                ]}
              />
            </View>
            {editFields.slice(3).map(([label, key]) => (
              <TextInput key={key} mode="outlined" dense label={label} value={String(draft[key] || "")} onChangeText={(v) => setDraft({ ...draft, [key]: v })} style={styles.field} />
            ))}
            <TextInput mode="outlined" dense label="Special Notes" value={String(draft.specialNotes || "")} onChangeText={(v) => setDraft({ ...draft, specialNotes: v })} style={styles.field} multiline />
          </View>
        ) : (
          <View style={styles.metaGrid}>
            {viewFields.map(([label, key]) => (
              <View
                key={key}
                style={[
                  styles.metaCard,
                  wide ? styles.metaCardWide : null,
                  { borderColor: theme.colors.outlineVariant, backgroundColor: theme.colors.surface },
                ]}
              >
                <Text style={[type.label, { color: mutedTextColor(theme) }]}>{label}</Text>
                <Text style={[styles.metaValue, { color: theme.colors.onSurface }]} numberOfLines={2}>
                  {(key === "woodType" ? woodLabel(formula[key]) : formula[key]) || "—"}
                </Text>
              </View>
            ))}
          </View>
        )}
        {model.specialNotes && !editing ? (
          <View style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
            <Text style={{ color: theme.colors.onSurface, fontWeight: "800" }}>
              Special Notes
            </Text>
            <Text style={{ color: theme.colors.onSurface, marginTop: 4 }}>{model.specialNotes}</Text>
          </View>
        ) : null}
        <Text style={[styles.section, { color: theme.colors.onSurface }]}>Formula Steps</Text>
        <View style={wide ? styles.stepGrid : null}>
          {(editing ? model.steps || [] : stepsForView(model.steps)).map((step, stepIndex, stepList) => {
            const tone = processTone(step.processName);
            const noteText = [step.importantNotes, step.notes].filter(Boolean).join("\n");
            const showNote = !!noteText.trim() || !!openNotes[stepIndex];
            const matches = step.matchedBy || [];
            const matchColors = matchPalette(theme);
            const stepCount = stepList.length;
            const stepTypeName = String(step.processName || "").trim() || tone.label;
            return (
              <View
                key={`${step.stepNumber}-${stepIndex}`}
                style={[
                  styles.card,
                  wide && styles.stepCard,
                  stepCardLayout(stepCount, wide),
                  { borderColor: tone.color, backgroundColor: tone.soft, borderLeftWidth: 6 },
                ]}
              >
                {!editing && matches.length ? (
                  <View
                    style={[
                      styles.stepMatch,
                      {
                        borderColor: matchColors.border,
                        backgroundColor: matchColors.background,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.stepMatchLabel,
                        { color: matchColors.label },
                      ]}
                    >
                      Same {tone.label.toLowerCase()} on {matches.length} other formula{matches.length === 1 ? "" : "s"}
                    </Text>
                    <View style={styles.stepMatchLinks}>
                      {matches.map((match) => (
                        <Pressable
                          key={String(match.formulaId)}
                          onPress={() => onOpen(match.formulaId)}
                          style={[
                            styles.stepMatchChip,
                            {
                              borderColor: matchColors.chipBorder,
                              backgroundColor: matchColors.chipBg,
                            },
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel={`Open matching formula ${matchFormulaLabel(match)}`}
                        >
                          <Text
                            style={[
                              styles.stepMatchNumber,
                              { color: matchColors.chipText },
                            ]}
                          >
                            {matchFormulaLabel(match)}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
                <View style={styles.stepHead}>
                  <Text style={{ color: tone.color, fontWeight: "800", letterSpacing: 0.4, flex: 1 }}>
                    Step {step.stepNumber}
                  </Text>
                  {editing ? (
                    <>
                      <IconButton
                        icon="arrow-up"
                        size={18}
                        disabled={stepIndex === 0}
                        onPress={() => moveStep(stepIndex, stepIndex - 1)}
                        accessibilityLabel="Move step up"
                      />
                      <IconButton
                        icon="arrow-down"
                        size={18}
                        disabled={stepIndex >= stepCount - 1}
                        onPress={() => moveStep(stepIndex, stepIndex + 1)}
                        accessibilityLabel="Move step down"
                      />
                      <IconButton
                        icon="delete-outline"
                        size={18}
                        iconColor={theme.colors.error}
                        onPress={() => removeStep(stepIndex)}
                        accessibilityLabel="Delete step"
                      />
                    </>
                  ) : isAdmin ? (
                    <IconButton
                      icon="delete-outline"
                      size={18}
                      iconColor={theme.colors.error}
                      onPress={() => {
                        setEditing(true);
                        removeStep(stepIndex);
                      }}
                      accessibilityLabel="Delete step"
                    />
                  ) : null}
                  {isAdmin ? (
                    <AppButton compact mode="text" onPress={() => copyStep(step)}>
                      Copy
                    </AppButton>
                  ) : null}
                </View>
                {editing ? (
                  <TextInput mode="outlined" label="Process" value={step.processName || ""} onChangeText={(v) => patchStep(stepIndex, { processName: v })} style={{ marginTop: 6, backgroundColor: theme.colors.surface }} />
                ) : (
                  <Text style={{ color: theme.colors.onSurface, fontWeight: "800", fontSize: 22, lineHeight: 26, marginBottom: 8 }}>{stepTypeName}</Text>
                )}
                {(step.ingredients || []).map((ing, index) => {
                  if (editing) {
                    return (
                      <View key={`${stepIndex}-${index}`} style={styles.ingRow}>
                        <TextInput mode="outlined" label="Qty" value={String(ing.quantityText || "")} onChangeText={(v) => patchIngredient(stepIndex, index, { quantityText: v })} style={styles.qtyField} />
                        <TextInput mode="outlined" label="Unit" value={ing.unit || ""} onChangeText={(v) => patchIngredient(stepIndex, index, { unit: v })} style={styles.unitField} />
                        <TextInput mode="outlined" label="Colorant" value={ing.name || ""} onChangeText={(v) => patchIngredient(stepIndex, index, { name: v })} style={styles.nameField} />
                        <AppButton compact mode="text" onPress={() => patchStep(stepIndex, { ingredients: step.ingredients.filter((_, i) => i !== index) })}>Remove</AppButton>
                      </View>
                    );
                  }
                  return (
                    <View key={`${ing.rawLine}-${index}`} style={[styles.ingLine, { borderColor: theme.colors.outlineVariant, backgroundColor: theme.colors.surface }]}>
                      <Text style={[styles.qty, { color: theme.colors.onSurface }]}>{qtyLabel(ing) || "—"}</Text>
                      <Text style={{ color: theme.colors.onSurface, fontWeight: "700", flex: 1 }}>
                        {ing.name}
                      </Text>
                      {ing.important ? <Text style={styles.importantTag}>Important</Text> : null}
                    </View>
                  );
                })}
                {editing ? (
                  <AppButton compact mode="text" onPress={() => patchStep(stepIndex, { ingredients: [...(step.ingredients || []), { quantityText: "", unit: "g", name: "", rawLine: "", important: false }] })}>
                    Add Colorant
                  </AppButton>
                ) : null}
                {editing && showNote ? (
                  <View style={styles.importantCard}>
                    <Text style={styles.importantTag}>Important</Text>
                    <TextInput
                      mode="outlined"
                      label="Important Note"
                      value={noteText}
                      onChangeText={(v) => patchStep(stepIndex, { importantNotes: v, notes: "", important: !!String(v).trim() })}
                      multiline
                      textColor="#7f1010"
                      outlineColor="#c62828"
                      activeOutlineColor="#c62828"
                      style={{ marginTop: 6, backgroundColor: "#fff" }}
                      contentStyle={{ fontWeight: "700", fontSize: 16 }}
                    />
                  </View>
                ) : null}
                {editing && !showNote ? (
                  <AppButton compact mode="text" onPress={() => setOpenNotes((current) => ({ ...current, [stepIndex]: true }))}>
                    Add Important Note
                  </AppButton>
                ) : null}
                {!editing && noteText.trim() ? (
                  <View style={styles.importantCard}>
                    <Text style={styles.importantTag}>Important</Text>
                    <Text style={{ color: "#b71c1c", fontWeight: "700", marginTop: 4 }}>{noteText}</Text>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
        {editing ? (
          <View style={styles.toolbar}>
            <AppButton mode="outlined" onPress={() => setDraft({ ...draft, steps: [...(draft.steps || []), { stepNumber: (draft.steps || []).length + 1, processName: "", notes: "", ingredients: [] }] })}>
              Add Step
            </AppButton>
            <AppButton
              mode="outlined"
              icon="content-paste"
              disabled={!copiedStep}
              onPress={pasteStep}
            >
              {copiedStep?.processName ? `Paste ${copiedStep.processName}` : "Paste step"}
            </AppButton>
          </View>
        ) : isAdmin && copiedStep ? (
          <AppButton mode="outlined" icon="content-paste" onPress={pasteStep}>
            {copiedStep.processName ? `Paste ${copiedStep.processName}` : "Paste step"}
          </AppButton>
        ) : null}
        <Text style={[styles.section, { color: theme.colors.onSurface }]}>Production Notes & History</Text>
        {isAdmin ? (
          <View style={styles.card}>
            <SegmentedButtons
              value={noteCategory}
              onValueChange={setNoteCategory}
              buttons={NOTE_CATEGORIES.slice(0, 3).map((value) => ({ value, label: titleWords(value) }))}
            />
            <TextInput mode="outlined" label="Note" value={noteBody} onChangeText={setNoteBody} multiline style={{ marginTop: 8 }} />
            <AppButton mode="contained" onPress={addNote} style={{ marginTop: 8 }}>Add Note</AppButton>
          </View>
        ) : null}
        {(formula.notes || []).map((note) => {
          const mine = String(note.authorUser || "").toLowerCase() === String(userName || "").toLowerCase();
          return (
            <View key={note.id} style={[styles.card, { borderColor: note.critical ? theme.colors.error : theme.colors.outlineVariant }]}>
              <Text style={{ color: theme.colors.primary, fontWeight: "700" }}>
                {titleWords(note.category)}{note.pinned ? " · Pinned" : ""}{note.edited ? " · Edited" : ""}
              </Text>
              {editingNote === note.id ? (
                <TextInput mode="outlined" value={noteBody} onChangeText={setNoteBody} multiline />
              ) : (
                <Text style={{ color: theme.colors.onSurface, marginVertical: 4 }}>{note.body}</Text>
              )}
              <Text style={{ color: theme.colors.onSurfaceVariant, fontSize: 12 }}>
                {displayUserName(note.authorUser)} · {formatWhen(note.createdAt)}
              </Text>
              {mine ? (
                <View style={styles.toolbar}>
                  <AppButton compact mode="text" onPress={() => { setEditingNote(note.id); setNoteBody(note.body); }}>Edit</AppButton>
                  {editingNote === note.id ? (
                    <AppButton compact onPress={() => runBusy(async () => { await StainFormulaService.updateNote(id, note.id, { body: noteBody, category: note.category }); setEditingNote(null); await load(); })}>Save Note</AppButton>
                  ) : null}
                  <AppButton compact mode="text" onPress={async () => {
                    const ok = await confirmAction("Delete note", "Remove your note?", { confirmLabel: "Delete", destructive: true });
                    if (!ok) return;
                    await runBusy(async () => {
                      await StainFormulaService.deleteNote(id, note.id);
                      await load();
                    });
                  }}>Delete</AppButton>
                </View>
              ) : null}
            </View>
          );
        })}
        <Text style={[styles.section, { color: theme.colors.onSurface }]}>Version History</Text>
        {(formula.revisions || []).length ? formula.revisions.map((rev) => (
          <View key={rev.id} style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
            <Text style={{ color: theme.colors.onSurface, fontWeight: "800" }}>
              {displayUserName(rev.editedBy, "unknown")} · {formatWhen(rev.createdAt)}
            </Text>
            <Text style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
              {rev.summary || "Saved a new version."}
            </Text>
          </View>
        )) : (
          <Text style={{ color: theme.colors.onSurfaceVariant }}>No edits yet. The first save after this version starts the history.</Text>
        )}
        <Modal visible={colorantReview} transparent animationType="fade" onRequestClose={() => setColorantReview(false)}>
          <Pressable style={styles.downloadOverlay} onPress={() => setColorantReview(false)}>
            <Pressable
              style={[styles.downloadCard, { backgroundColor: popupSurfaceColor(theme), maxWidth: 560 }]}
              onPress={(event) => event.stopPropagation()}
            >
              <Text style={[styles.downloadTitle, { color: theme.colors.onSurface }]}>Check these colorants</Text>
              <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 8 }}>
                These were not on the shop list. Edit the name if the reading is wrong, or leave them out.
              </Text>
              <ScrollView style={{ maxHeight: 360 }}>
                {colorantEdits.map((row, index) => (
                  <View key={`${row.stepIndex}-${row.ingIndex}`} style={{ marginBottom: 10 }}>
                    <Text style={{ color: theme.colors.onSurfaceVariant }}>{row.processName}</Text>
                    <View style={styles.ingRow}>
                      <TextInput mode="outlined" label="Qty" value={row.quantityText} onChangeText={(value) => setColorantEdits((current) => current.map((item, i) => i === index ? { ...item, quantityText: value } : item))} style={styles.qtyField} />
                      <TextInput mode="outlined" label="Unit" value={row.unit} onChangeText={(value) => setColorantEdits((current) => current.map((item, i) => i === index ? { ...item, unit: value } : item))} style={styles.unitField} />
                      <TextInput mode="outlined" label="Colorant" value={row.name} onChangeText={(value) => setColorantEdits((current) => current.map((item, i) => i === index ? { ...item, name: value } : item))} style={styles.nameField} />
                    </View>
                  </View>
                ))}
              </ScrollView>
              <View style={styles.toolbar}>
                <AppButton mode="outlined" onPress={() => {
                  const drop = new Set(colorantEdits.map((row) => `${row.stepIndex}:${row.ingIndex}`));
                  setDraft((current) => ({
                    ...current,
                    steps: (current.steps || []).map((step, stepIndex) => ({
                      ...step,
                      ingredients: (step.ingredients || []).filter((_, ingIndex) => !drop.has(`${stepIndex}:${ingIndex}`)),
                    })),
                  }));
                  setColorantReview(false);
                }}>Leave Out</AppButton>
                <AppButton mode="contained" onPress={() => {
                  setDraft((current) => ({
                    ...current,
                    steps: (current.steps || []).map((step, stepIndex) => ({
                      ...step,
                      ingredients: (step.ingredients || []).flatMap((ing, ingIndex) => {
                        const edit = colorantEdits.find((row) => row.stepIndex === stepIndex && row.ingIndex === ingIndex);
                        if (!edit) return [ing];
                        const name = String(edit.name || "").trim();
                        if (!name) return [];
                        return [{ ...ing, name, quantityText: edit.quantityText, unit: edit.unit, uncertain: false }];
                      }),
                    })),
                  }));
                  setColorantReview(false);
                }}>Use These Names</AppButton>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
        <Modal visible={dupOpen} transparent animationType="fade" onRequestClose={() => setDupOpen(false)}>
          <Pressable style={styles.downloadOverlay} onPress={() => setDupOpen(false)}>
            <Pressable
              style={[styles.downloadCard, { backgroundColor: popupSurfaceColor(theme) }]}
              onPress={(event) => event.stopPropagation()}
            >
              <View style={styles.downloadHeader}>
                <Text style={[styles.downloadTitle, { color: theme.colors.onSurface }]}>Duplicate formula</Text>
                <IconButton icon="close" size={20} onPress={() => setDupOpen(false)} accessibilityLabel="Close" />
              </View>
              <Text style={{ color: theme.colors.onSurfaceVariant, marginBottom: 8 }}>
                Copies the steps into a new custom number. Change the wood on the next screen if it is different.
              </Text>
              <TextInput
                mode="outlined"
                label="New custom number"
                value={dupNumber}
                onChangeText={setDupNumber}
                autoFocus
              />
              <AppButton mode="contained" onPress={confirmDuplicate} style={{ marginTop: 12 }}>
                Duplicate
              </AppButton>
            </Pressable>
          </Pressable>
        </Modal>
        <Modal visible={downloadOpen} transparent animationType="fade" onRequestClose={() => setDownloadOpen(false)}>
          <Pressable style={styles.downloadOverlay} onPress={() => setDownloadOpen(false)}>
            <Pressable
              style={[styles.downloadCard, { backgroundColor: popupSurfaceColor(theme) }]}
              onPress={(event) => event.stopPropagation()}
            >
              <View style={styles.downloadHeader}>
                <Text style={[styles.downloadTitle, { color: theme.colors.onSurface }]}>Download</Text>
                <IconButton icon="close" size={20} onPress={() => setDownloadOpen(false)} accessibilityLabel="Close" />
              </View>
              <AppButton mode="contained" onPress={() => downloadFormula("pdf")}>PDF</AppButton>
              <AppButton mode="outlined" onPress={() => downloadFormula("excel")} style={{ marginTop: 8 }}>Excel</AppButton>
            </Pressable>
          </Pressable>
        </Modal>
        <Modal visible={!!zoom} transparent animationType="fade" onRequestClose={() => setZoom(null)}>
          <Pressable style={styles.lightbox} onPress={() => setZoom(null)}>
            <View style={styles.lightboxFrame}>
              {zoom ? <Image source={{ uri: zoom }} style={styles.lightboxImg} resizeMode="contain" /> : null}
              <View style={styles.lightboxBar}>
                <Text style={styles.lightboxBarText}>{colorTitle}</Text>
              </View>
            </View>
            <Text style={{ color: "#fff", marginTop: 12 }}>Tap To Close</Text>
          </Pressable>
        </Modal>
        {isAdmin ? (
          <AppButton
            mode="text"
            textColor={theme.colors.error}
            onPress={async () => {
              const ok = await confirmAction("Delete formula", "This removes the formula and its notes.", { confirmLabel: "Delete", destructive: true });
              if (!ok) return;
              await runBusy(() => StainFormulaService.remove(id));
              onBack();
            }}
          >
            Delete Formula
          </AppButton>
        ) : null}
      </ScrollView>
      {busy ? (
        <View style={styles.busyCover}>
          <ActivityIndicator size="large" color="#fff" />
          <Text style={{ color: "#fff", marginTop: 12, fontWeight: "700" }}>Working</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerScroll: { flex: 1 },
  stickyTitle: {
    position: "sticky",
    top: 0,
    zIndex: 8,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    maxWidth: 1100,
    width: "100%",
    alignSelf: "center",
  },
  headerTopRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  headerNavBack: { alignSelf: "flex-start", transformOrigin: "left center" },
  headerNavEdit: { alignSelf: "flex-end", transformOrigin: "right center" },
  headerEditIcon: { margin: 0 },
  stickyTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  headerCenter: { flex: 1, alignItems: "flex-start", minWidth: 0, overflow: "visible" },
  headerTitleSlide: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    ...(Platform.OS === "web" ? { width: "fit-content" } : null),
  },
  headerDescription: { fontSize: 16, lineHeight: 22, fontStyle: "italic", textAlign: "left", marginTop: 2, alignSelf: "flex-start" },
  headerPhotoSlot: { alignItems: "center", flexShrink: 0, minWidth: 96 },
  headerPhotoBox: { borderRadius: 8, overflow: "hidden" },
  headerPhotoFill: { flex: 1 },
  headerPhotoEmpty: { borderWidth: 1, borderStyle: "dashed" },
  headerPhotoActions: { flexDirection: "row", alignItems: "center", marginTop: -4 },
  headerPhotoIcon: { margin: 0 },
  headerActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", paddingTop: 4 },
  headerActionsFade: { overflow: "hidden" },
  headerPhoto: { width: 96, height: 72, borderRadius: 8, backgroundColor: "#1c2638" },
  busyCover: {
    position: Platform.OS === "web" ? "fixed" : "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 40,
  },
  page: { padding: 16, paddingBottom: 48, maxWidth: 1100, width: "100%", alignSelf: "center", gap: 8 },
  lead: { fontSize: 14, lineHeight: 20 },
  search: { marginBottom: 4 },
  gap: { marginBottom: 4 },
  toolbar: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", marginVertical: 6 },
  backLine: { alignSelf: "flex-start" },
  actionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  woodMenu: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  card: { borderWidth: 1, borderRadius: radius.md || 8, padding: 12, marginTop: 8 },
  listCard: { flexDirection: "row", alignItems: "center" },
  cardThumb: { width: 72, height: 72, borderRadius: 8, backgroundColor: "#1c2638" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  gridCard: { width: "48%" },
  title: { fontSize: 40, fontWeight: "800", lineHeight: 46, textAlign: "left", alignSelf: "flex-start" },
  section: { fontSize: 18, fontWeight: "800", marginTop: 16 },
  metaGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  detailDivider: { height: 1, width: "100%", marginTop: 16, marginBottom: 4 },
  meta: { width: "48%", marginTop: 8, fontSize: 14 },
  metaStamp: { fontSize: 11, lineHeight: 14, marginTop: 2 },
  metaCard: {
    width: "48%",
    flexGrow: 0,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  metaCardWide: { width: "31.5%", flexGrow: 0 },
  metaValue: { fontSize: 13, lineHeight: 16, fontWeight: "700", marginTop: 1 },
  field: { width: "48%", marginTop: 8 },
  stepGrid: { flexDirection: "row", flexWrap: "wrap", gap: space[3] || 10 },
  stepCard: { minWidth: 0 },
  ingLine: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 6 },
  ingRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", marginTop: 6 },
  qty: { minWidth: 72, fontWeight: "800" },
  qtyField: { width: 72 },
  unitField: { width: 72 },
  nameField: { flex: 1, minWidth: 120 },
  stepHead: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 4 },
  stepMatch: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6, marginBottom: 8 },
  stepMatchLabel: { fontSize: 10, fontWeight: "800", marginBottom: 4, letterSpacing: 0.3, textTransform: "uppercase" },
  stepMatchLinks: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  stepMatchChip: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  stepMatchNumber: { fontSize: 11, fontWeight: "800" },
  importantCard: { backgroundColor: "#ffebee", borderColor: "#c62828", borderWidth: 1, borderRadius: 8, padding: 8, marginTop: 6 },
  importantTag: { color: "#b71c1c", fontWeight: "900", letterSpacing: 0.6, fontSize: 11 },
  photo: { width: 180, gap: 4 },
  photoImg: { width: 180, height: 140, borderRadius: 8, backgroundColor: "#111" },
  downloadOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center", padding: 16 },
  downloadCard: { width: "100%", maxWidth: 360, borderRadius: 12, padding: 16 },
  downloadHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  downloadTitle: { fontSize: 20, fontWeight: "700" },
  lightbox: { flex: 1, backgroundColor: "rgba(0,0,0,0.88)", alignItems: "center", justifyContent: "center", padding: 16 },
  lightboxFrame: { width: "100%", height: "80%", justifyContent: "flex-end" },
  lightboxImg: { width: "100%", height: "100%", position: "absolute", top: 0, left: 0 },
  lightboxBar: { backgroundColor: "rgba(0,0,0,0.72)", paddingVertical: 10, paddingHorizontal: 16, alignItems: "center" },
  lightboxBarText: { color: "#fff", fontWeight: "800", fontSize: 22 },
});
