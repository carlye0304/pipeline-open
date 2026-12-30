import {
  fuzzyFileMatches,
  parseLocationQuery,
  type UsageScope,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { CodeLocation } from "@t3tools/contracts/pipelineReadingPath";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { useGT } from "gt-react";
import {
  ChevronDown,
  Loader2,
  PanelBottom,
  Search,
  SquareArrowOutUpRight,
  TextSearch,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectWorkbenchSearchHistory, useDiffPanelStore } from "~/diffPanelStore";
import { cn, isMacPlatform } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { Checkbox } from "../ui/checkbox";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useCodeTheme } from "./codeThemes";
import { client, FileIcon, type WorkspaceProps } from "./common";
import {
  CodePreviewPane,
  HighlightedText,
  MatchHighlightText,
  SearchOptionToggle,
  SymbolBadge,
  type TextRange,
} from "./workbenchSearchParts";

export type SearchEverywhereTab = "all" | "files" | "symbols" | "text";

type SeRow =
  | { readonly kind: "section"; readonly key: string; readonly title: string }
  | {
      readonly kind: "file";
      readonly key: string;
      readonly path: string;
      readonly name: string;
      readonly dir: string;
      readonly nameIndices: readonly number[];
      readonly line: number | null;
      readonly column: number | null;
    }
  | {
      readonly kind: "symbol";
      readonly key: string;
      readonly hit: CodeLocation;
      readonly name: string;
      readonly indices: readonly number[];
    }
  | {
      readonly kind: "text";
      readonly key: string;
      readonly hit: CodeLocation;
    }
  | {
      readonly kind: "more";
      readonly key: string;
      readonly section: "files" | "symbols" | "text";
      readonly label: string;
    };

const TABS: readonly SearchEverywhereTab[] = ["all", "files", "symbols", "text"];
const ALL_SECTION_LIMIT = 6;
const MORE_STEP = 12;

function isSelectableRow(row: SeRow | undefined): boolean {
  return row !== undefined && row.kind !== "section";
}

function nextSelectableIndex(rows: readonly SeRow[], from: number, delta: 1 | -1): number {
  const len = rows.length;
  if (len === 0) return -1;
  let idx = from;
  for (let i = 0; i < len; i++) {
    idx = (idx + delta + len) % len;
    if (isSelectableRow(rows[idx])) return idx;
  }
  return -1;
}

function firstSelectableIndex(rows: readonly SeRow[]): number {
  return rows.findIndex((row) => isSelectableRow(row));
}

function textHighlightRange(hit: CodeLocation, query: string): TextRange | null {
  if (!query) return null;
  if (hit.endColumn && hit.endColumn > hit.column) {
    const len = hit.endColumn - hit.column;
    const at = hit.snippet.toLowerCase().indexOf(query.toLowerCase());
    if (at >= 0) return { from: at, to: at + Math.max(len, query.length) };
  }
  const at = hit.snippet.toLowerCase().indexOf(query.toLowerCase());
  return at >= 0 ? { from: at, to: at + query.length } : null;
}

function symbolMatchIndices(name: string, query: string): readonly number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const lower = name.toLowerCase();
  const sub = lower.indexOf(q);
  if (sub >= 0) return Array.from({ length: q.length }, (_, i) => sub + i);
  const out: number[] = [];
  let pos = 0;
  for (const ch of q) {
    const at = lower.indexOf(ch, pos);
    if (at < 0) return [];
    out.push(at);
    pos = at + 1;
  }
  return out;
}

export function SearchEverywhere({
  data,
  projectId,
  environmentId,
  initialTab,
  initialQuery,
  session,
  recentFiles,
  onPick,
  onOpenFindInFiles,
  onClose,
}: WorkspaceProps & {
  readonly initialTab: SearchEverywhereTab;
  readonly initialQuery: string;
  readonly session: number;
  readonly recentFiles: readonly string[];
  readonly onPick: (target: {
    readonly path: string;
    readonly line?: number;
    readonly column?: number;
  }) => void;
  readonly onOpenFindInFiles: (query: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isMac = isMacPlatform(navigator.platform);
  const { id: themeId, style: themeStyle, isDark } = useCodeTheme();
  const history = useDiffPanelStore((s) => selectWorkbenchSearchHistory(s, "everywhere"));
  const [tab, setTab] = useState<SearchEverywhereTab>(initialTab);
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery.trim());
  const [scope, setScope] = useState<UsageScope>("all");
  const [preview, setPreview] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [limits, setLimits] = useState<{ files: number; symbols: number; text: number }>({
    files: ALL_SECTION_LIMIT,
    symbols: ALL_SECTION_LIMIT,
    text: ALL_SECTION_LIMIT,
  });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastSession, setLastSession] = useState(session);
  const [lastResetKey, setLastResetKey] = useState(`${initialTab}\0${initialQuery}`);
  const historyPos = useRef(-1);
  const historyDraft = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  if (session !== lastSession) {
    setLastSession(session);
    setTab(initialTab);
    if (initialQuery) {
      setQuery(initialQuery);
      setDebounced(initialQuery.trim());
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus and select the Search Everywhere input whenever a session opens or retriggers.
  useLayoutEffect(() => {
    if (session < 0 || !tab) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [session, tab]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce remote symbol and text queries while typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 90);
    return () => window.clearTimeout(timer);
  }, [query]);

  const parsed = parseLocationQuery(query);
  const parsedDebounced = parseLocationQuery(debounced);
  const fileText = parsed.text;
  const remoteText = parsedDebounced.text;

  const changedSet = new Set(data.changes.map((c) => c.path));
  const fileSet = new Set(data.files);

  const scopedFiles =
    scope === "changed"
      ? data.changes.map((c) => c.path).filter((p) => fileSet.has(p))
      : scope === "production"
        ? data.files.filter((p) => !isTestChangedFile(p))
        : scope === "tests"
          ? data.files.filter((p) => isTestChangedFile(p))
          : data.files;

  const needsSymbols = (tab === "symbols" || tab === "all") && Boolean(remoteText);
  const needsText = (tab === "text" || tab === "all") && Boolean(remoteText);

  const symbolResult = useEnvironmentQuery(
    needsSymbols
      ? client.search({
          environmentId,
          input: {
            projectId,
            snapshot: data.snapshot,
            query: remoteText,
            changed: scope === "changed",
            mode: "symbols",
            scope,
          },
        })
      : null,
  );
  const textResult = useEnvironmentQuery(
    needsText
      ? client.search({
          environmentId,
          input: {
            projectId,
            snapshot: data.snapshot,
            query: remoteText,
            changed: scope === "changed",
            mode: "text",
            scope,
            ...(tab === "text" ? { caseSensitive, wholeWord, regex } : {}),
          },
        })
      : null,
  );

  const loading =
    Boolean(fileText) &&
    ((needsSymbols && (remoteText !== fileText || symbolResult.isPending)) ||
      (needsText && (remoteText !== fileText || textResult.isPending)));

  const rows: SeRow[] = [];
  if (tab === "all") {
    if (!fileText) {
      const existingRecent = recentFiles.filter(
        (p) => fileSet.has(p) && (scope !== "changed" || changedSet.has(p)),
      );
      if (existingRecent.length > 0) {
        rows.push({ kind: "section", key: "sec:recent", title: gt`Recent Files` });
        for (const p of existingRecent.slice(0, 15)) {
          const slash = p.lastIndexOf("/");
          rows.push({
            kind: "file",
            key: `recent:${p}`,
            path: p,
            name: slash < 0 ? p : p.slice(slash + 1),
            dir: slash < 0 ? "" : p.slice(0, slash),
            nameIndices: [],
            line: null,
            column: null,
          });
        }
      }
    } else {
      const fileHits = fuzzyFileMatches(scopedFiles, fileText, limits.files + 1);
      if (fileHits.length > 0) {
        rows.push({ kind: "section", key: "sec:files", title: gt`Files` });
        for (const hit of fileHits.slice(0, limits.files)) {
          rows.push({
            kind: "file",
            key: `file:${hit.path}`,
            path: hit.path,
            name: hit.name,
            dir: hit.dir,
            nameIndices: hit.nameIndices,
            line: parsed.line,
            column: parsed.column,
          });
        }
        if (fileHits.length > limits.files) {
          rows.push({ kind: "more", key: "more:files", section: "files", label: gt`… more files` });
        }
      }
      const symHits = symbolResult.data ?? [];
      if (symHits.length > 0) {
        rows.push({ kind: "section", key: "sec:symbols", title: gt`Symbols` });
        for (const hit of symHits.slice(0, limits.symbols)) {
          const symName = hit.symbolName ?? remoteText;
          rows.push({
            kind: "symbol",
            key: `sym:${hit.path}:${hit.line}:${hit.column}:${symName}`,
            hit,
            name: symName,
            indices: symbolMatchIndices(symName, remoteText),
          });
        }
        if (symHits.length > limits.symbols) {
          rows.push({
            kind: "more",
            key: "more:symbols",
            section: "symbols",
            label: gt`… more symbols`,
          });
        }
      }
      const txtHits = textResult.data ?? [];
      if (txtHits.length > 0) {
        rows.push({ kind: "section", key: "sec:text", title: gt`Text` });
        for (const hit of txtHits.slice(0, limits.text)) {
          rows.push({
            kind: "text",
            key: `txt:${hit.path}:${hit.line}:${hit.column}`,
            hit,
          });
        }
        if (txtHits.length > limits.text) {
          rows.push({ kind: "more", key: "more:text", section: "text", label: gt`… more text` });
        }
      }
    }
  } else if (tab === "files") {
    const fileHits = fuzzyFileMatches(scopedFiles, fileText, 100);
    for (const hit of fileHits) {
      rows.push({
        kind: "file",
        key: `file:${hit.path}`,
        path: hit.path,
        name: hit.name,
        dir: hit.dir,
        nameIndices: hit.nameIndices,
        line: parsed.line,
        column: parsed.column,
      });
    }
  } else if (tab === "symbols") {
    for (const hit of symbolResult.data ?? []) {
      const symName = hit.symbolName ?? remoteText;
      rows.push({
        kind: "symbol",
        key: `sym:${hit.path}:${hit.line}:${hit.column}:${symName}`,
        hit,
        name: symName,
        indices: symbolMatchIndices(symName, remoteText),
      });
    }
  } else {
    for (const hit of textResult.data ?? []) {
      rows.push({
        kind: "text",
        key: `txt:${hit.path}:${hit.line}:${hit.column}`,
        hit,
      });
    }
  }

  const resetKey = `${tab}\0${query}\0${scope}`;
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    setSelectedIndex(Math.max(0, firstSelectableIndex(rows)));
    setLimits({
      files: ALL_SECTION_LIMIT,
      symbols: ALL_SECTION_LIMIT,
      text: ALL_SECTION_LIMIT,
    });
  }

  const activeIndex = isSelectableRow(rows[selectedIndex])
    ? selectedIndex
    : firstSelectableIndex(rows);
  const activeRow = activeIndex >= 0 ? rows[activeIndex] : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the active option scrolled into view during keyboard navigation.
  useLayoutEffect(() => {
    if (activeIndex < 0) return;
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function rememberQuery() {
    if (query.trim()) {
      useDiffPanelStore.getState().rememberSearchQuery("everywhere", query);
    }
  }

  function activate(row: SeRow | undefined) {
    if (!row || row.kind === "section") return;
    if (row.kind === "more") {
      setLimits((prev) => ({ ...prev, [row.section]: prev[row.section] + MORE_STEP }));
      return;
    }
    rememberQuery();
    if (row.kind === "file") {
      onPick({
        path: row.path,
        ...(row.line !== null ? { line: row.line } : {}),
        ...(row.column !== null ? { column: row.column } : {}),
      });
      return;
    }
    onPick({
      path: row.hit.path,
      line: row.hit.line,
      column: row.hit.column,
    });
  }

  function cycleTab(delta: 1 | -1) {
    const idx = TABS.indexOf(tab);
    const next = TABS[(idx + delta + TABS.length) % TABS.length]!;
    historyPos.current = -1;
    setTab(next);
  }

  function browseHistory(delta: 1 | -1) {
    if (history.length === 0) return;
    const nextPos = Math.max(-1, Math.min(history.length - 1, historyPos.current + delta));
    if (nextPos === historyPos.current) return;
    if (historyPos.current < 0) historyDraft.current = query;
    historyPos.current = nextPos;
    setQuery(nextPos < 0 ? historyDraft.current : history[nextPos]!);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      cycleTab(event.shiftKey ? -1 : 1);
      return;
    }
    if (tab === "text" && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      if (event.code === "KeyC") {
        event.preventDefault();
        setCaseSensitive(!caseSensitive);
        return;
      }
      if (event.code === "KeyW") {
        event.preventDefault();
        setWholeWord(!wholeWord);
        return;
      }
      if (event.code === "KeyX") {
        event.preventDefault();
        setRegex(!regex);
        return;
      }
    }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      browseHistory(event.key === "ArrowUp" ? 1 : -1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (mod && tab === "text") {
        rememberQuery();
        onOpenFindInFiles(fileText);
        return;
      }
      activate(activeRow);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = nextSelectableIndex(rows, activeIndex, event.key === "ArrowDown" ? 1 : -1);
      if (next >= 0) setSelectedIndex(next);
      return;
    }
    if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      const step = event.key === "PageDown" ? 1 : -1;
      let cursor = activeIndex;
      for (let i = 0; i < 8; i++) {
        const next = nextSelectableIndex(rows, cursor, step);
        if (next < 0) break;
        cursor = next;
      }
      if (cursor >= 0) setSelectedIndex(cursor);
    }
  }

  const tabLabels: Record<SearchEverywhereTab, string> = {
    all: gt`All`,
    files: gt`Files`,
    symbols: gt`Symbols`,
    text: gt`Text`,
  };
  const scopeLabels: Record<UsageScope, string> = {
    all: gt`All Places`,
    changed: gt`Changed Files`,
    production: gt`Production Files`,
    tests: gt`Test Files`,
  };

  const previewTarget =
    activeRow?.kind === "file"
      ? { path: activeRow.path, line: activeRow.line ?? 1, range: null }
      : activeRow?.kind === "symbol"
        ? {
            path: activeRow.hit.path,
            line: activeRow.hit.line,
            range: {
              from: activeRow.hit.column - 1,
              to: (activeRow.hit.endColumn ?? activeRow.hit.column + activeRow.name.length) - 1,
            },
          }
        : activeRow?.kind === "text"
          ? {
              path: activeRow.hit.path,
              line: activeRow.hit.line,
              range: {
                from: activeRow.hit.column - 1,
                to:
                  (activeRow.hit.endColumn ??
                    activeRow.hit.column + Math.max(1, remoteText.length)) - 1,
              },
            }
          : null;

  const footerText =
    activeRow?.kind === "file"
      ? activeRow.line !== null
        ? `${activeRow.path}:${activeRow.line}`
        : activeRow.path
      : activeRow?.kind === "symbol" || activeRow?.kind === "text"
        ? `${activeRow.hit.path}:${activeRow.hit.line}`
        : "";

  const previewShown = preview && rows.length > 0;
  const selectedRowClass = isDark
    ? "bg-(--code-selection) text-white [&_.text-muted-foreground]:text-white/75 [&_.text-foreground]:text-white"
    : "bg-(--code-selection) text-workbench-selected";

  return (
    <div
      className="fixed inset-0 z-[130] flex items-start justify-center bg-black/25 px-4 pt-16 dark:bg-black/40"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        data-search-everywhere
        data-code-theme={themeId}
        style={themeStyle}
        data-slot="dialog-popup"
        data-open=""
        role="dialog"
        aria-modal="true"
        aria-label={gt`Search Everywhere`}
        className="flex max-h-[min(600px,80vh)] w-[min(700px,94vw)] flex-col overflow-hidden rounded-lg border border-foreground/15 bg-(--code-popup) font-sans text-xs text-popover-foreground shadow-2xl ring-1 ring-black/20 dark:ring-white/10"
      >
        <div className="flex min-h-[44px] shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-(--code-chrome) px-2 py-1.5">
          <div role="tablist" aria-label={gt`Search scope`} className="flex items-center gap-0.5">
            {TABS.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-se-tab={id}
                aria-selected={tab === id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setTab(id);
                  inputRef.current?.focus();
                }}
                className={cn(
                  "h-[26px] rounded-sm border px-2.5 text-xs font-medium whitespace-nowrap transition-colors",
                  tab === id
                    ? "border-primary/40 bg-(--code-selection) text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
                )}
              >
                {tabLabels[id]}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            {tab === "all" ? (
              <label className="flex cursor-pointer items-center gap-1.5 px-1 text-2xs text-muted-foreground select-none hover:text-foreground">
                <Checkbox
                  checked={scope === "changed"}
                  onCheckedChange={(next) => {
                    setScope(next === true ? "changed" : "all");
                    inputRef.current?.focus();
                  }}
                />
                <span>{gt`Changed only`}</span>
              </label>
            ) : (
              <Menu>
                <MenuTrigger
                  aria-label={gt`Search scope`}
                  render={
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-2xs text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                    />
                  }
                >
                  <span>{scopeLabels[scope]}</span>
                  <ChevronDown className="size-3" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {(["all", "changed", "production", "tests"] as const).map((key) => (
                    <MenuItem
                      key={key}
                      onClick={() => {
                        setScope(key);
                        inputRef.current?.focus();
                      }}
                    >
                      {scopeLabels[key]}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
            <SharedTooltipTrigger
              label={gt`Preview`}
              render={
                <button
                  type="button"
                  aria-label={gt`Preview`}
                  aria-pressed={preview}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setPreview(!preview)}
                  className={cn(
                    "flex size-6 items-center justify-center rounded-sm transition-colors",
                    preview
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
                  )}
                >
                  <PanelBottom className="size-3.5" />
                </button>
              }
            />
            <SharedTooltipTrigger
              label={
                tab === "text"
                  ? `${gt`Open in Find in Files`} (${isMac ? "⌘↵" : "Ctrl+Enter"})`
                  : gt`Open in Find in Files`
              }
              render={
                <button
                  type="button"
                  aria-label={gt`Open in Find in Files`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    rememberQuery();
                    onOpenFindInFiles(fileText);
                  }}
                  className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                >
                  <SquareArrowOutUpRight className="size-3.5" />
                </button>
              }
            />
          </div>
        </div>

        <div className="mx-3 shrink-0">
          <div className="flex h-[34px] items-center gap-1.5 border-b border-border px-0.5 focus-within:border-primary">
            <Menu>
              <MenuTrigger
                aria-label={gt`Search history`}
                render={
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    className="flex h-5 shrink-0 items-center gap-0.5 rounded-xs px-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  />
                }
              >
                <Search className="size-3.5" />
                <ChevronDown className="size-2.5" />
              </MenuTrigger>
              <MenuPopup align="start">
                {history.length === 0 ? (
                  <MenuItem disabled>{gt`No recent searches`}</MenuItem>
                ) : (
                  history.map((item) => (
                    <MenuItem
                      key={item}
                      onClick={() => {
                        setQuery(item);
                        inputRef.current?.focus();
                      }}
                    >
                      <span className="max-w-72 truncate font-mono text-xs" dir="ltr">
                        {item}
                      </span>
                    </MenuItem>
                  ))
                )}
              </MenuPopup>
            </Menu>
            <input
              ref={inputRef}
              value={query}
              spellCheck={false}
              autoComplete="off"
              role="combobox"
              aria-expanded
              aria-autocomplete="list"
              aria-label={gt`Search query`}
              placeholder={
                tab === "files"
                  ? gt`Search files (supports file.ts:line)…`
                  : tab === "symbols"
                    ? gt`Search symbols…`
                    : tab === "text"
                      ? gt`Search text…`
                      : gt`Search files, symbols, text…`
              }
              onChange={(event) => {
                historyPos.current = -1;
                setQuery(event.target.value);
              }}
              onKeyDown={handleKeyDown}
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {tab === "text" && (
              <div className="flex shrink-0 items-center gap-0.5">
                <SearchOptionToggle
                  label={gt`Match Case`}
                  shortcut={isMac ? "⌥C" : "Alt+C"}
                  glyph="Aa"
                  pressed={caseSensitive}
                  onToggle={() => setCaseSensitive(!caseSensitive)}
                />
                <SearchOptionToggle
                  label={gt`Words`}
                  shortcut={isMac ? "⌥W" : "Alt+W"}
                  glyph="W"
                  pressed={wholeWord}
                  onToggle={() => setWholeWord(!wholeWord)}
                />
                <SearchOptionToggle
                  label={gt`Regex`}
                  shortcut={isMac ? "⌥X" : "Alt+X"}
                  glyph=".*"
                  pressed={regex}
                  onToggle={() => setRegex(!regex)}
                />
              </div>
            )}
            {loading && (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            )}
            <span className="hidden shrink-0 text-3xs text-muted-foreground/80 sm:inline">
              {tab === "text"
                ? gt`${{ shortcut: isMac ? "⌘↵" : "Ctrl+Enter" }} Find in Files`
                : gt`Tab to switch`}
            </span>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {rows.length > 0 ? (
            <div
              ref={listRef}
              role="listbox"
              aria-label={gt`Search results`}
              className={cn(
                "overflow-auto px-1.5 py-1.5",
                previewShown
                  ? "max-h-[210px] shrink-0"
                  : "max-h-[min(420px,56vh)] min-h-0 flex-auto",
              )}
            >
              {rows.map((row, idx) => {
                if (row.kind === "section") {
                  return (
                    <div
                      key={row.key}
                      className="flex h-6 items-center px-2 text-3xs font-semibold tracking-wide text-muted-foreground uppercase select-none"
                    >
                      {row.title}
                    </div>
                  );
                }
                const isSelected = idx === activeIndex;
                const prevRow = rows[idx - 1];
                const repeatTextFile =
                  row.kind === "text" &&
                  prevRow?.kind === "text" &&
                  prevRow.hit.path === row.hit.path;
                return (
                  <button
                    key={row.key}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-result-path={
                      row.kind === "file"
                        ? row.path
                        : row.kind === "symbol" || row.kind === "text"
                          ? row.hit.path
                          : undefined
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      setSelectedIndex(idx);
                      if (!preview || row.kind === "more" || event.detail >= 2) {
                        activate(row);
                      }
                    }}
                    className={cn(
                      "flex h-6 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                      isSelected ? selectedRowClass : "hover:bg-foreground/6",
                    )}
                  >
                    {row.kind === "more" ? (
                      <span className="pl-6 text-muted-foreground">{row.label}</span>
                    ) : row.kind === "file" ? (
                      <>
                        <FileIcon path={row.path} />
                        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
                          <span className="shrink-0 truncate font-medium text-foreground" dir="ltr">
                            <HighlightedText text={row.name} indices={row.nameIndices} />
                            {row.line !== null && (
                              <span className="text-muted-foreground">:{row.line}</span>
                            )}
                          </span>
                          {row.dir && (
                            <span
                              className="min-w-0 truncate text-2xs text-muted-foreground"
                              dir="ltr"
                            >
                              {row.dir}
                            </span>
                          )}
                        </span>
                      </>
                    ) : row.kind === "symbol" ? (
                      <>
                        <SymbolBadge kind={row.hit.symbolKind} />
                        <span
                          className="min-w-0 shrink-0 truncate font-mono text-foreground"
                          dir="ltr"
                        >
                          <HighlightedText text={row.name} indices={row.indices} />
                        </span>
                        <span
                          className="ml-auto flex min-w-0 items-baseline gap-1.5 truncate text-2xs text-muted-foreground"
                          dir="ltr"
                        >
                          <span className="truncate">{row.hit.path}</span>
                          <span className="shrink-0 tabular-nums">{row.hit.line}</span>
                        </span>
                      </>
                    ) : (
                      <>
                        <TextSearch className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate font-mono text-2xs" dir="ltr">
                          <MatchHighlightText
                            text={row.hit.snippet}
                            ranges={(() => {
                              const r = textHighlightRange(row.hit, remoteText);
                              return r ? [r] : [];
                            })()}
                          />
                        </span>
                        <span className="ml-2 flex max-w-[40%] shrink-0 items-baseline gap-1.5 text-2xs text-muted-foreground">
                          <span
                            className={cn(
                              "truncate",
                              repeatTextFile && !isSelected && "opacity-50",
                            )}
                            dir="ltr"
                          >
                            {row.hit.path.split("/").at(-1)}
                          </span>
                          <span className="shrink-0 tabular-nums">{row.hit.line}</span>
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex h-16 items-center justify-center text-xs text-muted-foreground">
              {loading
                ? gt`Searching…`
                : !fileText
                  ? tab === "all"
                    ? gt`Type to search files, symbols, or text`
                    : gt`Type to search`
                  : gt`Nothing found`}
            </div>
          )}

          {previewShown && previewTarget && (
            <div className="flex h-[260px] min-h-0 flex-1 flex-col overflow-hidden">
              <CodePreviewPane
                data={data}
                projectId={projectId}
                environmentId={environmentId}
                path={previewTarget.path}
                line={previewTarget.line}
                highlightRange={previewTarget.range}
                onOpenLine={(line) => {
                  rememberQuery();
                  onPick({ path: previewTarget.path, line, column: 1 });
                }}
              />
            </div>
          )}
        </div>

        {rows.length > 0 && (
          <footer className="flex h-[30px] shrink-0 items-center justify-between gap-3 border-t border-border bg-(--code-chrome) px-3 text-2xs text-muted-foreground">
            <span className="min-w-0 truncate" dir="ltr">
              {footerText}
            </span>
            <span className="shrink-0 text-3xs">{gt`↵ Open · ⎋ Close`}</span>
          </footer>
        )}
      </div>
    </div>
  );
}
