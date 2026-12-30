import {
  collectProjectFileMasks,
  disambiguateFilePaths,
  validateFindRegex,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { CodeLocation } from "@t3tools/contracts/pipelineReadingPath";
import { useGT } from "gt-react";
import { ChevronDown, Loader2, Pin, Search, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectWorkbenchSearchHistory, useDiffPanelStore } from "~/diffPanelStore";
import { cn, isMacPlatform } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { Checkbox } from "../ui/checkbox";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useCodeTheme } from "./codeThemes";
import { client, type WorkspaceProps } from "./common";
import {
  CodePreviewPane,
  MatchHighlightText,
  SearchOptionToggle,
  type TextRange,
} from "./workbenchSearchParts";

type ScopeTab = "project" | "directory" | "scope";
type NamedScope = "all" | "changed" | "production" | "tests" | "open" | "recent";

const REGEX_SYNTAX_RE = /[.$|()[\]{}^?*+\\]/;

function couldBeRegex(text: string): boolean {
  if (!REGEX_SYNTAX_RE.test(text)) return false;
  return validateFindRegex(text) === null;
}

function parentDirOf(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash > 0 ? filePath.slice(0, slash) : "";
}

function snippetRangeForMatch(
  hit: CodeLocation,
  pattern: string,
  caseSensitive: boolean,
  isRegex: boolean,
): TextRange | null {
  if (!pattern) return null;
  if (isRegex) {
    try {
      const re = new RegExp(pattern, caseSensitive ? "" : "i");
      const m = re.exec(hit.snippet);
      if (m && m[0]!.length > 0) return { from: m.index, to: m.index + m[0]!.length };
    } catch {
      return null;
    }
    return null;
  }
  const hay = caseSensitive ? hit.snippet : hit.snippet.toLowerCase();
  const needle = caseSensitive ? pattern : pattern.toLowerCase();
  const at = hay.indexOf(needle);
  return at >= 0 ? { from: at, to: at + needle.length } : null;
}

export function FindInFiles({
  data,
  projectId,
  environmentId,
  initialQuery,
  currentPath,
  openPaths,
  recentFiles,
  session,
  onPick,
  onClose,
}: WorkspaceProps & {
  readonly initialQuery: string;
  readonly currentPath: string;
  readonly openPaths: readonly string[];
  readonly recentFiles: readonly string[];
  readonly session: number;
  readonly onPick: (target: {
    readonly path: string;
    readonly line: number;
    readonly column: number;
  }) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isMac = isMacPlatform(navigator.platform);
  const { id: themeId, style: themeStyle, isDark } = useCodeTheme();
  const searchHistory = useDiffPanelStore((s) => selectWorkbenchSearchHistory(s, "findInFiles"));
  const savedMasks = useDiffPanelStore((s) => selectWorkbenchSearchHistory(s, "fileMasks"));
  const projectMasks = collectProjectFileMasks(data.files);

  const [pattern, setPattern] = useState(initialQuery);
  const [debouncedPattern, setDebouncedPattern] = useState(initialQuery);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [fileMask, setFileMask] = useState(projectMasks[0] ?? "");
  const [scopeTab, setScopeTab] = useState<ScopeTab>("project");
  const [directory, setDirectory] = useState(() => parentDirOf(currentPath));
  const [namedScope, setNamedScope] = useState<NamedScope>("all");
  const [pinned, setPinned] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastSession, setLastSession] = useState(session);
  const [lastResultKey, setLastResultKey] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const maskInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  if (session !== lastSession) {
    setLastSession(session);
    if (initialQuery) {
      setPattern(initialQuery);
      setDebouncedPattern(initialQuery);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus and select the Find in Files query field when opened or retriggered.
  useLayoutEffect(() => {
    if (session < 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce workspace search requests while typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedPattern(pattern), 120);
    return () => window.clearTimeout(timer);
  }, [pattern]);

  const regexError = isRegex ? validateFindRegex(pattern) : null;
  const activeQuery = debouncedPattern.trim();
  const canQuery = Boolean(activeQuery) && !regexError;

  const effectiveScope: "all" | "changed" | "production" | "tests" =
    scopeTab === "scope"
      ? namedScope === "open" || namedScope === "recent"
        ? "all"
        : namedScope
      : "all";
  const effectivePaths =
    scopeTab === "scope" && namedScope === "open"
      ? openPaths
      : scopeTab === "scope" && namedScope === "recent"
        ? recentFiles
        : undefined;
  const effectiveDirectory = scopeTab === "directory" ? directory.trim() : "";
  const effectiveMask = maskEnabled ? fileMask.trim() : "";
  const emptyExplicitPaths = effectivePaths !== undefined && effectivePaths.length === 0;

  const result = useEnvironmentQuery(
    canQuery && !emptyExplicitPaths
      ? client.search({
          environmentId,
          input: {
            projectId,
            snapshot: data.snapshot,
            query: activeQuery,
            changed: effectiveScope === "changed",
            mode: "text",
            caseSensitive,
            wholeWord,
            regex: isRegex,
            scope: effectiveScope,
            ...(effectiveMask ? { fileMask: effectiveMask } : {}),
            ...(effectiveDirectory ? { directory: effectiveDirectory } : {}),
            ...(effectivePaths ? { paths: effectivePaths } : {}),
          },
        })
      : null,
  );

  const stale =
    pattern.trim() !== activeQuery || (canQuery && !emptyExplicitPaths && result.isPending);
  const rows: readonly CodeLocation[] = !canQuery || emptyExplicitPaths ? [] : (result.data ?? []);

  const resultKey = JSON.stringify([
    activeQuery,
    caseSensitive,
    wholeWord,
    isRegex,
    effectiveMask,
    effectiveDirectory,
    scopeTab,
    namedScope,
  ]);
  if (resultKey !== lastResultKey) {
    setLastResultKey(resultKey);
    setSelectedIndex(0);
  }

  const activeIndex = rows.length > 0 ? Math.min(selectedIndex, rows.length - 1) : -1;
  const selected = activeIndex >= 0 ? rows[activeIndex] : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the active search match scrolled into view.
  useLayoutEffect(() => {
    if (activeIndex < 0) return;
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const uniqueFiles = new Set(rows.map((r) => r.path));
  const disambiguatedDirs = disambiguateFilePaths([...uniqueFiles]);

  function remember() {
    if (pattern.trim()) {
      useDiffPanelStore.getState().rememberSearchQuery("findInFiles", pattern);
    }
    if (maskEnabled && fileMask.trim()) {
      useDiffPanelStore.getState().rememberSearchQuery("fileMasks", fileMask);
    }
  }

  function closePopup() {
    remember();
    onClose();
  }

  function openRow(hit: CodeLocation | undefined) {
    if (!hit) return;
    remember();
    onPick({ path: hit.path, line: hit.line, column: hit.column });
    if (!pinned) onClose();
  }

  function clearOptions() {
    setCaseSensitive(false);
    setWholeWord(false);
    setIsRegex(false);
    setMaskEnabled(false);
  }

  function selectScopeTab(next: ScopeTab) {
    if (next === "directory" && scopeTab !== "directory" && !directory.trim()) {
      setDirectory(parentDirOf(currentPath));
    }
    setScopeTab(next);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePopup();
      return;
    }
    if (
      event.key === "Backspace" &&
      event.altKey &&
      event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      clearOptions();
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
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
        setIsRegex(!isRegex);
        return;
      }
      if (event.code === "KeyK") {
        event.preventDefault();
        const next = !maskEnabled;
        setMaskEnabled(next);
        if (next) window.setTimeout(() => maskInputRef.current?.select(), 0);
        return;
      }
      if (event.code === "KeyP") {
        event.preventDefault();
        selectScopeTab("project");
        return;
      }
      if (event.code === "KeyD") {
        event.preventDefault();
        selectScopeTab("directory");
        return;
      }
      if (event.code === "KeyS") {
        event.preventDefault();
        selectScopeTab("scope");
        return;
      }
    }
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target !== inputRef.current) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      openRow(selected);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (rows.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex((activeIndex + delta + rows.length) % rows.length);
      return;
    }
    if (event.key === "PageDown" || event.key === "PageUp") {
      if (rows.length === 0) return;
      event.preventDefault();
      const delta = event.key === "PageDown" ? 8 : -8;
      setSelectedIndex(Math.max(0, Math.min(rows.length - 1, activeIndex + delta)));
    }
  }

  const namedScopeLabels: Record<NamedScope, string> = {
    all: gt`Project Files`,
    changed: gt`Changed Files`,
    production: gt`Project Production Files`,
    tests: gt`Project Test Files`,
    open: gt`Open Files`,
    recent: gt`Recently Viewed Files`,
  };

  const scopeTabLabels: Record<ScopeTab, string> = {
    project: gt`In Project`,
    directory: gt`Directory`,
    scope: gt`Scope`,
  };

  const usedOptions = [
    caseSensitive && { label: gt`Match Case`, key: isMac ? "⌥C" : "Alt+C" },
    wholeWord && { label: gt`Words`, key: isMac ? "⌥W" : "Alt+W" },
    isRegex && { label: gt`Regex`, key: isMac ? "⌥X" : "Alt+X" },
    Boolean(effectiveMask) && { label: gt`File mask`, key: isMac ? "⌥K" : "Alt+K" },
  ].filter((item): item is { label: string; key: string } => Boolean(item));

  const offerRegex = Boolean(activeQuery) && !isRegex && couldBeRegex(activeQuery);
  const allMasks = [...new Set([...savedMasks, ...projectMasks])];

  const previewHighlightRange =
    selected && activeQuery
      ? {
          from: selected.column - 1,
          to: (selected.endColumn ?? selected.column + activeQuery.length) - 1,
        }
      : null;

  const selectedRowClass = isDark
    ? "bg-(--code-selection) text-white [&_.text-muted-foreground]:text-white/75"
    : "bg-(--code-selection) text-workbench-selected";

  return (
    <div
      className={cn(
        "fixed inset-0 z-[130] flex items-start justify-center px-4 pt-12",
        pinned ? "pointer-events-none" : "bg-black/25 dark:bg-black/40",
      )}
      onPointerDown={(event) => {
        if (!pinned && event.target === event.currentTarget) closePopup();
      }}
    >
      <div
        data-find-in-files
        data-code-theme={themeId}
        style={themeStyle}
        data-slot="dialog-popup"
        data-open=""
        role="dialog"
        aria-modal={!pinned}
        aria-label={gt`Find in Files`}
        onKeyDown={handleKeyDown}
        className="pointer-events-auto flex h-[min(640px,86vh)] w-[min(820px,95vw)] flex-col overflow-hidden rounded-lg border border-foreground/15 bg-(--code-popup) font-sans text-xs text-popover-foreground shadow-2xl ring-1 ring-black/20 dark:ring-white/10"
      >
        <header className="flex h-[42px] shrink-0 items-center gap-2.5 border-b border-border bg-(--code-chrome) px-4">
          <span className="shrink-0 font-semibold text-foreground">{gt`Find in Files`}</span>
          <span
            data-find-in-files-status
            aria-live="polite"
            className="flex min-w-0 items-center gap-1.5 truncate text-2xs text-muted-foreground tabular-nums"
          >
            {stale && activeQuery && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
            {rows.length > 0 && (
              <span>
                {gt`${{ matches: rows.length }} matches in ${{ files: uniqueFiles.size }} files`}
              </span>
            )}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none hover:text-foreground">
              <Checkbox
                checked={maskEnabled}
                onCheckedChange={(next) => {
                  const enabled = next === true;
                  setMaskEnabled(enabled);
                  if (enabled) {
                    window.setTimeout(() => maskInputRef.current?.select(), 0);
                  }
                }}
              />
              <span>{gt`File mask:`}</span>
            </label>
            <div
              className={cn(
                "flex h-6 items-center rounded-sm border border-border bg-background pl-1.5",
                !maskEnabled && "opacity-60",
              )}
            >
              <input
                ref={maskInputRef}
                value={fileMask}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- File glob pattern placeholder stays literal.
                placeholder={projectMasks[0] ?? "*.ts"}
                aria-label={gt`File mask`}
                spellCheck={false}
                onChange={(event) => {
                  setFileMask(event.target.value);
                  if (!maskEnabled) setMaskEnabled(true);
                }}
                className="w-[108px] bg-transparent font-mono text-2xs text-foreground outline-none placeholder:text-muted-foreground"
              />
              <Menu>
                <MenuTrigger
                  aria-label={gt`Recent file masks`}
                  render={
                    <button
                      type="button"
                      className="flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <ChevronDown className="size-3" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {allMasks.length === 0 ? (
                    <MenuItem disabled>{gt`No file masks`}</MenuItem>
                  ) : (
                    allMasks.map((mask) => (
                      <MenuItem
                        key={mask}
                        onClick={() => {
                          setFileMask(mask);
                          setMaskEnabled(true);
                        }}
                      >
                        <span className="font-mono text-xs" dir="ltr">
                          {mask}
                        </span>
                      </MenuItem>
                    ))
                  )}
                </MenuPopup>
              </Menu>
            </div>
            <SharedTooltipTrigger
              label={gt`Pin Window`}
              render={
                <button
                  type="button"
                  aria-label={gt`Pin Window`}
                  aria-pressed={pinned}
                  onClick={() => setPinned(!pinned)}
                  className={cn(
                    "flex size-6 items-center justify-center rounded-sm transition-colors",
                    pinned
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
                  )}
                >
                  <Pin className="size-3.5" />
                </button>
              }
            />
            <SharedTooltipTrigger
              label={`${gt`Close`} (Esc)`}
              render={
                <button
                  type="button"
                  aria-label={gt`Close`}
                  onClick={closePopup}
                  className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              }
            />
          </div>
        </header>

        <div className="shrink-0 px-2.5 pt-2">
          <div
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-sm border bg-background px-2 focus-within:border-primary",
              regexError ? "border-error/70 focus-within:border-error" : "border-border",
            )}
          >
            <Menu>
              <MenuTrigger
                aria-label={gt`Recent searches`}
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
                {searchHistory.length === 0 ? (
                  <MenuItem disabled>{gt`No recent searches`}</MenuItem>
                ) : (
                  searchHistory.map((item) => (
                    <MenuItem
                      key={item}
                      onClick={() => {
                        setPattern(item);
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
              value={pattern}
              spellCheck={false}
              autoComplete="off"
              aria-label={gt`Text to find`}
              placeholder={gt`Search`}
              onChange={(event) => setPattern(event.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent font-mono text-xs text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground"
            />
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
                pressed={isRegex}
                onToggle={() => setIsRegex(!isRegex)}
              />
            </div>
          </div>
          {regexError && <div className="pt-1 pl-1 text-2xs text-error">{regexError}</div>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-2 pb-1.5">
          <div role="tablist" aria-label={gt`Search scope`} className="flex items-center gap-1">
            {(["project", "directory", "scope"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-find-scope-tab={id}
                aria-selected={scopeTab === id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectScopeTab(id)}
                className={cn(
                  "h-6 rounded-sm px-2.5 text-xs transition-colors",
                  scopeTab === id
                    ? "bg-foreground/12 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                )}
              >
                {scopeTabLabels[id]}
              </button>
            ))}
          </div>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5">
            {scopeTab === "directory" && (
              <input
                value={directory}
                spellCheck={false}
                aria-label={gt`Directory`}
                placeholder={gt`Directory (relative to project root)`}
                onChange={(event) => setDirectory(event.target.value)}
                className="h-6 w-full max-w-[360px] rounded-sm border border-border bg-background px-2 font-mono text-2xs text-foreground outline-none focus:border-primary"
              />
            )}
            {scopeTab === "scope" && (
              <Menu>
                <MenuTrigger
                  aria-label={gt`Named scope`}
                  render={
                    <button
                      type="button"
                      className="flex h-6 items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-2xs text-foreground hover:bg-accent"
                    />
                  }
                >
                  <span>{namedScopeLabels[namedScope]}</span>
                  <ChevronDown className="size-3 text-muted-foreground" />
                </MenuTrigger>
                <MenuPopup align="end">
                  {(["all", "changed", "production", "tests"] as const).map((key) => (
                    <MenuItem key={key} onClick={() => setNamedScope(key)}>
                      {namedScopeLabels[key]}
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  {(["open", "recent"] as const).map((key) => (
                    <MenuItem key={key} onClick={() => setNamedScope(key)}>
                      {namedScopeLabels[key]}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {rows.length > 0 ? (
            <>
              <div
                ref={listRef}
                role="listbox"
                aria-label={gt`Matches`}
                className={cn(
                  "h-[38%] min-h-[110px] shrink-0 overflow-auto px-1.5 py-1",
                  stale && "opacity-60",
                )}
              >
                {rows.map((hit, idx) => {
                  const isSelected = idx === activeIndex;
                  const repeatFile = !isSelected && rows[idx - 1]?.path === hit.path;
                  const fileName = hit.path.split("/").at(-1) ?? hit.path;
                  const extraDir = disambiguatedDirs.get(hit.path);
                  const matchRange = snippetRangeForMatch(hit, activeQuery, caseSensitive, isRegex);
                  return (
                    <button
                      key={`${hit.path}:${hit.line}:${hit.column}:${hit.endColumn ?? 0}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-result-path={hit.path}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        setSelectedIndex(idx);
                        if (event.detail >= 2) openRow(hit);
                      }}
                      className={cn(
                        "flex h-6 w-full items-center gap-3 rounded-md px-2.5 text-left text-xs transition-colors",
                        isSelected ? selectedRowClass : "hover:bg-foreground/6",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-2xs" dir="ltr">
                        <MatchHighlightText
                          text={hit.snippet}
                          ranges={matchRange ? [matchRange] : []}
                        />
                      </span>
                      <span className="flex max-w-[42%] shrink-0 items-baseline gap-1.5 text-2xs text-muted-foreground">
                        <span className={cn("truncate", repeatFile && "opacity-45")} dir="ltr">
                          {fileName}
                          {extraDir && <span className="ml-1 opacity-70">{extraDir}</span>}
                        </span>
                        <span className="shrink-0 tabular-nums">{hit.line}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <CodePreviewPane
                  data={data}
                  projectId={projectId}
                  environmentId={environmentId}
                  path={selected?.path ?? null}
                  line={selected?.line ?? 1}
                  highlightRange={previewHighlightRange}
                  onOpenLine={(line) => {
                    if (!selected) return;
                    openRow({ ...selected, line, column: 1 });
                  }}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted-foreground">
              {!activeQuery ? (
                <span>{gt`Type search query to find in files`}</span>
              ) : regexError ? (
                <span className="text-error">{regexError}</span>
              ) : stale ? (
                <span>{gt`Searching…`}</span>
              ) : result.error ? (
                <span>{gt`Search failed`}</span>
              ) : (
                <>
                  <span>{gt`Nothing found`}</span>
                  {offerRegex && (
                    <button
                      type="button"
                      onClick={() => setIsRegex(true)}
                      className="text-primary hover:underline"
                    >
                      {gt`Search with Regex`} ({isMac ? "⌥X" : "Alt+X"})
                    </button>
                  )}
                  {usedOptions.length > 0 && (
                    <div className="mt-1 flex flex-col items-center gap-1 text-2xs">
                      <span>
                        {usedOptions.map((item) => `${item.label} ${item.key}`).join(" · ")}
                      </span>
                      <button
                        type="button"
                        onClick={clearOptions}
                        className="text-primary hover:underline"
                      >
                        {gt`Clear all options`} ({isMac ? "⇧⌥⌫" : "Shift+Alt+Backspace"})
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <footer className="flex h-[38px] shrink-0 items-center justify-between gap-3 border-t border-border bg-(--code-chrome) px-4 text-2xs text-muted-foreground">
          <span className="truncate">
            {scopeTab === "directory" && effectiveDirectory
              ? gt`Directory: ${{ dir: effectiveDirectory }}`
              : scopeTab === "scope"
                ? namedScopeLabels[namedScope]
                : gt`In Project`}
          </span>
          <span className="shrink-0 text-3xs">{gt`↵ Open · ↑↓ Preview · ⎋ Close`}</span>
        </footer>
      </div>
    </div>
  );
}
