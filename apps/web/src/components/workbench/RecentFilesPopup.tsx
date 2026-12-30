import { getFiletypeFromFileName, type ThemedToken } from "@pierre/diffs";
import {
  dedentSnippetLines,
  fuzzyMatchText,
  initialRecentFileIndex,
  sharedFileNames,
  type RecentWorkbenchLocation,
  type WorkbenchSidebarTab,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { WorkspaceSnapshot } from "@t3tools/contracts/pipelineReadingPath";
import { useGT } from "gt-react";
import { FolderTree, GitCompareArrows, Route, Search, TextSearch } from "lucide-react";
import { type KeyboardEvent, Suspense, use, useLayoutEffect, useRef, useState } from "react";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { cn, isMacPlatform } from "~/lib/utils";
import { Checkbox } from "../ui/checkbox";
import { useCodeTheme } from "./codeThemes";
import { FileIcon } from "./common";
import { HighlightedText } from "./workbenchSearchParts";

export type RecentPopupMode = "files" | "locations";

type ToolAction =
  | { readonly id: "changes" | "files" | "chains"; readonly tab: WorkbenchSidebarTab }
  | { readonly id: "findInFiles" }
  | { readonly id: "searchEverywhere" };

interface ToolEntry {
  readonly action: ToolAction;
  readonly title: string;
  readonly shortcut?: string;
  readonly icon: typeof GitCompareArrows;
  readonly indices: readonly number[];
}

function textAfterCaret(target: EventTarget): boolean {
  if (!(target instanceof HTMLInputElement)) return false;
  const { selectionStart, selectionEnd, value } = target;
  return selectionStart !== selectionEnd || (selectionEnd ?? value.length) < value.length;
}

function formatLocationAge(ms: number, now: number, gt: ReturnType<typeof useGT>): string {
  if (!ms) return "";
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return gt`Just now`;
  if (minutes === 1) return gt`1 minute ago`;
  if (minutes < 60) return gt`${{ minutes }} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours === 1) return gt`1 hour ago`;
  if (hours < 24) return gt`${{ hours }} hours ago`;
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function RecentFilesPopup({
  mode,
  changedOnly,
  session,
  data,
  activePath,
  recentFiles,
  recentLocations,
  hasPinnedChains,
  onToggleChangedOnly,
  onSwitchMode,
  onOpenFile,
  onOpenLocation,
  onRemoveRecentFile,
  onDismissLocation,
  onOpenSidebarTab,
  onOpenFindInFiles,
  onOpenSearchEverywhere,
  onClose,
}: {
  readonly mode: RecentPopupMode;
  readonly changedOnly: boolean;
  readonly session: number;
  readonly data: WorkspaceSnapshot;
  readonly activePath: string;
  readonly recentFiles: readonly string[];
  readonly recentLocations: readonly RecentWorkbenchLocation[];
  readonly hasPinnedChains: boolean;
  readonly onToggleChangedOnly: () => void;
  readonly onSwitchMode: (next: RecentPopupMode) => void;
  readonly onOpenFile: (path: string) => void;
  readonly onOpenLocation: (target: {
    readonly path: string;
    readonly line: number;
    readonly column: number;
  }) => void;
  readonly onRemoveRecentFile: (path: string) => void;
  readonly onDismissLocation: (path: string, line: number) => void;
  readonly onOpenSidebarTab: (tab: WorkbenchSidebarTab) => void;
  readonly onOpenFindInFiles: () => void;
  readonly onOpenSearchEverywhere: (tab: "all" | "files", query?: string) => void;
  readonly onClose: () => void;
}) {
  if (mode === "locations") {
    return (
      <RecentLocationsDialog
        key={`loc:${session}`}
        changedOnly={changedOnly}
        data={data}
        recentLocations={recentLocations}
        onToggleChangedOnly={onToggleChangedOnly}
        onOpenLocation={onOpenLocation}
        onDismissLocation={onDismissLocation}
        onClose={onClose}
      />
    );
  }
  return (
    <RecentFilesDialog
      key={`files:${session}`}
      changedOnly={changedOnly}
      data={data}
      activePath={activePath}
      recentFiles={recentFiles}
      hasPinnedChains={hasPinnedChains}
      onToggleChangedOnly={onToggleChangedOnly}
      onSwitchToLocations={() => onSwitchMode("locations")}
      onOpenFile={onOpenFile}
      onRemoveRecentFile={onRemoveRecentFile}
      onOpenSidebarTab={onOpenSidebarTab}
      onOpenFindInFiles={onOpenFindInFiles}
      onOpenSearchEverywhere={onOpenSearchEverywhere}
      onClose={onClose}
    />
  );
}

function RecentFilesDialog({
  changedOnly,
  data,
  activePath,
  recentFiles,
  hasPinnedChains,
  onToggleChangedOnly,
  onSwitchToLocations,
  onOpenFile,
  onRemoveRecentFile,
  onOpenSidebarTab,
  onOpenFindInFiles,
  onOpenSearchEverywhere,
  onClose,
}: {
  readonly changedOnly: boolean;
  readonly data: WorkspaceSnapshot;
  readonly activePath: string;
  readonly recentFiles: readonly string[];
  readonly hasPinnedChains: boolean;
  readonly onToggleChangedOnly: () => void;
  readonly onSwitchToLocations: () => void;
  readonly onOpenFile: (path: string) => void;
  readonly onRemoveRecentFile: (path: string) => void;
  readonly onOpenSidebarTab: (tab: WorkbenchSidebarTab) => void;
  readonly onOpenFindInFiles: () => void;
  readonly onOpenSearchEverywhere: (tab: "all" | "files", query?: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isMac = isMacPlatform(navigator.platform);
  const { id: themeId, style: themeStyle, isDark } = useCodeTheme();
  const [query, setQuery] = useState("");
  const [column, setColumn] = useState<"files" | "tools">("files");
  const [fileIndex, setFileIndex] = useState<number | null>(null);
  const [toolIndex, setToolIndex] = useState(0);
  const [lastChangedOnly, setLastChangedOnly] = useState(changedOnly);
  const inputRef = useRef<HTMLInputElement>(null);
  const filesListRef = useRef<HTMLDivElement>(null);

  if (changedOnly !== lastChangedOnly) {
    setLastChangedOnly(changedOnly);
    setFileIndex(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the speed-search input on open so typing filters immediately.
  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  const fileSet = new Set(data.files);
  const changesByPath = new Map(data.changes.map((c) => [c.path, c]));
  const trimmed = query.trim();

  const fileItems: Array<{
    readonly path: string;
    readonly name: string;
    readonly dir: string;
    readonly indices: readonly number[];
  }> = [];
  for (const path of recentFiles) {
    if (!fileSet.has(path) && !changesByPath.has(path)) continue;
    if (changedOnly && !changesByPath.has(path)) continue;
    const slash = path.lastIndexOf("/");
    const name = slash < 0 ? path : path.slice(slash + 1);
    const dir = slash < 0 ? "" : path.slice(0, slash);
    let indices: readonly number[] = [];
    if (trimmed) {
      const hit = fuzzyMatchText(name, trimmed);
      if (hit) indices = hit.indices;
      else if (!fuzzyMatchText(path, trimmed, { wordAligned: true })) continue;
    }
    fileItems.push({ path, name, dir, indices });
  }
  const sharedNames = sharedFileNames(fileItems.map((item) => item.path));

  const allTools: ReadonlyArray<Omit<ToolEntry, "indices">> = [
    {
      action: { id: "changes", tab: "changes" },
      title: gt({ context: "changed files in the Code workbench" })`Changes`,
      icon: GitCompareArrows,
    },
    {
      action: { id: "files", tab: "files" },
      title: gt`Files`,
      icon: FolderTree,
    },
    ...(hasPinnedChains
      ? [
          {
            action: { id: "chains" as const, tab: "chains" as const },
            title: gt`Reading chains`,
            icon: Route,
          },
        ]
      : []),
    {
      action: { id: "findInFiles" },
      title: gt`Find in Files`,
      shortcut: isMac ? "⌘⇧F" : "Ctrl+Shift+F",
      icon: TextSearch,
    },
    {
      action: { id: "searchEverywhere" },
      title: gt`Search Everywhere`,
      shortcut: "⇧⇧",
      icon: Search,
    },
  ];

  const tools: ToolEntry[] = [];
  for (const item of allTools) {
    if (!trimmed) {
      tools.push({ ...item, indices: [] });
      continue;
    }
    const hit = fuzzyMatchText(item.title, trimmed);
    if (hit) tools.push({ ...item, indices: hit.indices });
  }

  const fIndex = fileItems.length
    ? Math.min(
        fileIndex ?? initialRecentFileIndex(fileItems, activePath, query),
        fileItems.length - 1,
      )
    : -1;
  const tIndex = tools.length ? Math.min(toolIndex, tools.length - 1) : -1;
  const effectiveColumn =
    column === "files" && !fileItems.length && tools.length
      ? "tools"
      : column === "tools" && !tools.length
        ? "files"
        : column;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the highlighted recent file row visible when stepping with arrows.
  useLayoutEffect(() => {
    if (effectiveColumn !== "files" || fIndex < 0) return;
    filesListRef.current?.children[fIndex]?.scrollIntoView({ block: "nearest" });
  }, [effectiveColumn, fIndex]);

  const selectedFile = effectiveColumn === "files" && fIndex >= 0 ? fileItems[fIndex] : undefined;

  function activateTool(entry: ToolEntry | undefined) {
    if (!entry) return;
    onClose();
    if ("tab" in entry.action) {
      onOpenSidebarTab(entry.action.tab);
    } else if (entry.action.id === "findInFiles") {
      onOpenFindInFiles();
    } else {
      onOpenSearchEverywhere("all");
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (effectiveColumn === "files") {
        if (selectedFile) {
          onOpenFile(selectedFile.path);
          onClose();
        } else if (trimmed) {
          onClose();
          onOpenSearchEverywhere("files", trimmed);
        }
      } else if (tools[tIndex]) {
        activateTool(tools[tIndex]);
      } else if (trimmed) {
        onClose();
        onOpenSearchEverywhere("files", trimmed);
      }
      return;
    }
    if (
      (event.key === "Delete" && !textAfterCaret(event.target)) ||
      (event.key === "Backspace" && !query)
    ) {
      if (effectiveColumn === "files" && selectedFile) {
        event.preventDefault();
        onRemoveRecentFile(selectedFile.path);
        setFileIndex(Math.max(0, Math.min(fIndex, fileItems.length - 2)));
      }
      return;
    }
    if (
      event.key === "Tab" ||
      ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !query)
    ) {
      event.preventDefault();
      event.stopPropagation();
      setColumn(
        event.key === "ArrowLeft"
          ? "tools"
          : event.key === "ArrowRight"
            ? "files"
            : effectiveColumn === "files"
              ? "tools"
              : "files",
      );
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      if (effectiveColumn === "files" && fileItems.length > 0) {
        setFileIndex((fIndex + delta + fileItems.length) % fileItems.length);
      } else if (effectiveColumn === "tools" && tools.length > 0) {
        setToolIndex((tIndex + delta + tools.length) % tools.length);
      }
      return;
    }
    if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      const delta = event.key === "PageDown" ? 8 : -8;
      if (effectiveColumn === "files" && fileItems.length > 0) {
        setFileIndex(Math.max(0, Math.min(fileItems.length - 1, fIndex + delta)));
      } else if (effectiveColumn === "tools" && tools.length > 0) {
        setToolIndex(Math.max(0, Math.min(tools.length - 1, tIndex + delta)));
      }
    }
  }

  const title = changedOnly ? gt`Recently Changed Files` : gt`Recent Files`;
  const recentShortcut = isMac ? "⌘E" : "Ctrl+E";
  const locationsShortcut = isMac ? "⇧⌘E" : "Ctrl+Shift+E";
  const footerPath = selectedFile?.path ?? "";
  const selectedRowClass = isDark
    ? "bg-(--code-selection) text-white [&_.text-muted-foreground]:text-white/75 [&_.text-foreground]:text-white [&_.text-info]:text-white [&_.text-success]:text-white [&_.text-error]:text-white"
    : "bg-(--code-selection) text-workbench-selected";

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/25 px-4 py-6 dark:bg-black/40"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        data-recent-files-popup
        data-code-theme={themeId}
        style={themeStyle}
        data-slot="dialog-popup"
        data-open=""
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={handleKeyDown}
        onMouseDown={(event) => {
          if (
            event.target instanceof Element &&
            !event.target.closest('input, label, [data-slot="checkbox"]')
          ) {
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className="flex max-h-[82vh] w-[min(720px,94vw)] flex-col overflow-hidden rounded-lg border border-foreground/15 bg-(--code-popup) font-sans text-xs text-popover-foreground shadow-2xl ring-1 ring-black/20 dark:ring-white/10"
      >
        <header className="flex h-[40px] shrink-0 items-center gap-3 border-b border-border bg-(--code-chrome) pr-3 pl-4">
          <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{title}</span>
          <span
            className={cn(
              "flex h-6 min-w-0 flex-[0_1_220px] items-center gap-1.5 rounded-sm px-1.5 transition-colors",
              query && "bg-background ring-1 ring-border",
            )}
          >
            <Search
              className={cn("size-3.5 shrink-0 text-muted-foreground", !query && "invisible")}
            />
            <input
              ref={inputRef}
              value={query}
              spellCheck={false}
              autoComplete="off"
              aria-label={gt`Filter recent files`}
              onChange={(event) => {
                setQuery(event.target.value);
                setFileIndex(null);
                setToolIndex(0);
              }}
              className={cn(
                "h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none",
                !query && "caret-transparent",
              )}
            />
          </span>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none hover:text-foreground">
            <Checkbox
              checked={changedOnly}
              onCheckedChange={() => {
                onToggleChangedOnly();
                inputRef.current?.focus();
              }}
            />
            <span>{gt`Show changed only`}</span>
            <span className="font-mono text-3xs text-muted-foreground/80">{recentShortcut}</span>
          </label>
        </header>

        <div className="flex h-[min(440px,62vh)] min-h-0 flex-auto">
          <div className="flex w-[clamp(156px,31%,224px)] shrink-0 flex-col border-r border-border pt-1.5 pb-1">
            <div
              role="listbox"
              aria-label={gt`Tool windows`}
              className="min-h-0 flex-1 overflow-auto px-1.5"
            >
              {tools.map((entry, idx) => {
                const Icon = entry.icon;
                const isSelected = effectiveColumn === "tools" && idx === tIndex;
                return (
                  <button
                    key={entry.action.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => activateTool(entry)}
                    className={cn(
                      "flex h-6 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                      isSelected ? selectedRowClass : "hover:bg-foreground/6",
                    )}
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <HighlightedText
                      text={entry.title}
                      indices={entry.indices}
                      className="min-w-0 flex-1 truncate"
                    />
                    {entry.shortcut && (
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {entry.shortcut}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mx-2 mt-1 shrink-0 border-t border-border pt-1">
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onSwitchToLocations}
                className="flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
              >
                <span className="truncate">{gt`Recent Locations`}</span>
                <span className="shrink-0 font-mono text-3xs text-muted-foreground/80">
                  {locationsShortcut}
                </span>
              </button>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col py-1.5">
            {fileItems.length > 0 ? (
              <div
                ref={filesListRef}
                role="listbox"
                aria-label={gt`Recent files`}
                className="min-h-0 flex-1 overflow-auto px-1.5"
              >
                {fileItems.map((item, idx) => {
                  const isSelected = effectiveColumn === "files" && idx === fIndex;
                  const isCurrent = item.path === activePath;
                  const change = changesByPath.get(item.path);
                  const showDir = sharedNames.has(item.name) && Boolean(item.dir);
                  const nameColor =
                    change?.status === "D"
                      ? "text-error"
                      : change?.status === "A"
                        ? "text-success"
                        : change
                          ? "text-info"
                          : "text-foreground";
                  return (
                    <button
                      key={item.path}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-recent-file={item.path}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        onOpenFile(item.path);
                        onClose();
                      }}
                      className={cn(
                        "flex h-6 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                        isSelected ? selectedRowClass : "hover:bg-foreground/6",
                      )}
                    >
                      <FileIcon path={item.path} />
                      <span
                        className={cn(
                          "min-w-0 shrink-0 truncate",
                          nameColor,
                          isCurrent && "pr-0.5 italic",
                        )}
                        dir="ltr"
                      >
                        <HighlightedText text={item.name} indices={item.indices} />
                      </span>
                      {showDir && (
                        <span
                          className="min-w-0 flex-1 truncate text-2xs text-muted-foreground"
                          dir="ltr"
                        >
                          {item.dir}
                        </span>
                      )}
                      {change && (
                        <span
                          className={cn(
                            "ml-auto shrink-0 font-mono text-3xs font-semibold",
                            change.status === "D"
                              ? "text-error"
                              : change.status === "A"
                                ? "text-success"
                                : "text-info",
                          )}
                        >
                          {change.status}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-muted-foreground">
                {query
                  ? gt`No matching recent files. Press Enter to search all files.`
                  : changedOnly
                    ? gt`No recently viewed changed files`
                    : gt`No recent files`}
              </div>
            )}
          </div>
        </div>

        <footer className="flex h-[30px] shrink-0 items-center border-t border-border bg-(--code-chrome) px-3 text-2xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate text-left" dir="rtl">
            <bdi dir="ltr">{footerPath}</bdi>
          </span>
        </footer>
      </div>
    </div>
  );
}

function LocationSnippetLines({
  lines,
  start,
  caret,
  tokenLines,
}: {
  readonly lines: readonly string[];
  readonly start: number;
  readonly caret: number;
  readonly tokenLines?: readonly (readonly ThemedToken[])[] | undefined;
}) {
  return (
    <div
      dir="ltr"
      className="overflow-hidden rounded-xs border border-border/60 bg-background py-0.5 font-mono text-2xs leading-5 text-foreground"
    >
      {lines.map((lineText, i) => {
        const lineNo = start + i;
        const isCaret = lineNo === caret;
        const tokens = tokenLines?.[i];
        return (
          <div
            key={lineNo}
            className={cn(
              "flex gap-2.5 px-1.5 whitespace-pre",
              isCaret ? "bg-(--code-active)" : "opacity-85",
            )}
          >
            <span
              className={cn(
                "w-8 shrink-0 text-right text-3xs tabular-nums select-none",
                isCaret ? "font-medium text-foreground/80" : "text-muted-foreground/75",
              )}
            >
              {lineNo}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {tokens?.length
                ? tokens.map((token) => (
                    <span
                      key={token.offset}
                      style={token.color ? { color: token.color } : undefined}
                    >
                      {token.content}
                    </span>
                  ))
                : lineText || " "}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function HighlightedLocationSnippet({
  path,
  lines,
  start,
  caret,
  theme,
}: {
  readonly path: string;
  readonly lines: readonly string[];
  readonly start: number;
  readonly caret: number;
  readonly theme: string;
}) {
  const lang = getFiletypeFromFileName(path);
  const highlighter = use(getSyntaxHighlighterPromise(lang, theme));
  let tokenLines: readonly (readonly ThemedToken[])[] | undefined;
  if (lines.length > 0 && !/\.mdx?$/i.test(path)) {
    try {
      tokenLines = highlighter.codeToTokens(lines.join("\n"), { lang, theme }).tokens;
    } catch {
      tokenLines = undefined;
    }
  }
  return <LocationSnippetLines lines={lines} start={start} caret={caret} tokenLines={tokenLines} />;
}

function RecentLocationsDialog({
  changedOnly,
  data,
  recentLocations,
  onToggleChangedOnly,
  onOpenLocation,
  onDismissLocation,
  onClose,
}: {
  readonly changedOnly: boolean;
  readonly data: WorkspaceSnapshot;
  readonly recentLocations: readonly RecentWorkbenchLocation[];
  readonly onToggleChangedOnly: () => void;
  readonly onOpenLocation: (target: {
    readonly path: string;
    readonly line: number;
    readonly column: number;
  }) => void;
  readonly onDismissLocation: (path: string, line: number) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isMac = isMacPlatform(navigator.platform);
  const { id: themeId, style: themeStyle, highlight: highlightTheme, isDark } = useCodeTheme();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [now] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the filter input on open.
  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  const changedSet = new Set(data.changes.map((c) => c.path));
  const trimmed = query.trim().toLowerCase();

  const items: Array<{
    readonly loc: RecentWorkbenchLocation;
    readonly name: string;
    readonly dir: string;
    readonly nameIndices: readonly number[];
    readonly isChanged: boolean;
  }> = [];
  for (const loc of recentLocations) {
    const isChanged = changedSet.has(loc.path);
    if (changedOnly && !isChanged) continue;
    const slash = loc.path.lastIndexOf("/");
    const name = slash < 0 ? loc.path : loc.path.slice(slash + 1);
    const dir = slash < 0 ? "" : loc.path.slice(0, slash);
    let nameIndices: readonly number[] = [];
    if (trimmed) {
      const hit = fuzzyMatchText(name, trimmed);
      if (hit) nameIndices = hit.indices;
      else if (
        !loc.path.toLowerCase().includes(trimmed) &&
        !loc.snippet.some((line) => line.toLowerCase().includes(trimmed))
      ) {
        continue;
      }
    }
    items.push({ loc, name, dir, nameIndices, isChanged });
  }

  const activeIndex = items.length > 0 ? Math.min(index, items.length - 1) : -1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the active recent location card scrolled into view.
  useLayoutEffect(() => {
    if (activeIndex < 0) return;
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function open(entry: (typeof items)[number] | undefined) {
    if (!entry) return;
    onOpenLocation({
      path: entry.loc.path,
      line: entry.loc.line,
      column: entry.loc.column,
    });
    onClose();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      open(items[activeIndex]);
      return;
    }
    if (
      ((event.key === "Delete" && !textAfterCaret(event.target)) ||
        (event.key === "Backspace" && !query)) &&
      items[activeIndex]
    ) {
      event.preventDefault();
      const target = items[activeIndex]!.loc;
      onDismissLocation(target.path, target.line);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (items.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setIndex((activeIndex + delta + items.length) % items.length);
    }
  }

  const title = changedOnly ? gt`Recently Changed Locations` : gt`Recent Locations`;
  const shortcut = isMac ? "⇧⌘E" : "Ctrl+Shift+E";
  const selectedCardClass = isDark
    ? "bg-(--code-selection) [&_[data-location-header]]:text-white [&_[data-location-header]_.text-muted-foreground]:text-white/75 [&_[data-location-header]_.text-foreground]:text-white [&_[data-location-header]_.text-info]:text-white"
    : "bg-(--code-selection)";

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/25 px-4 py-6 dark:bg-black/40"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        data-recent-locations-popup
        data-code-theme={themeId}
        style={themeStyle}
        data-slot="dialog-popup"
        data-open=""
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={handleKeyDown}
        onMouseDown={(event) => {
          if (
            event.target instanceof Element &&
            !event.target.closest('input, label, [data-slot="checkbox"]')
          ) {
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className="flex max-h-[82vh] w-[min(720px,94vw)] flex-col overflow-hidden rounded-lg border border-foreground/15 bg-(--code-popup) font-sans text-xs text-popover-foreground shadow-2xl ring-1 ring-black/20 dark:ring-white/10"
      >
        <header className="flex h-[40px] shrink-0 items-center gap-3 border-b border-border bg-(--code-chrome) pr-3 pl-4">
          <span className="shrink-0 font-semibold text-foreground">{title}</span>
          <span className="ml-auto flex h-6 min-w-0 flex-[0_1_250px] items-center gap-1.5 rounded-sm bg-background px-1.5 ring-1 ring-border">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              value={query}
              spellCheck={false}
              autoComplete="off"
              placeholder={gt`Type to filter by file name or code`}
              aria-label={gt`Filter recent locations`}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
          </span>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none hover:text-foreground">
            <Checkbox
              checked={changedOnly}
              onCheckedChange={() => {
                onToggleChangedOnly();
                inputRef.current?.focus();
              }}
            />
            <span>{gt`Show changed only`}</span>
            <span className="font-mono text-3xs text-muted-foreground/80">{shortcut}</span>
          </label>
        </header>

        <div
          ref={listRef}
          role="listbox"
          aria-label={gt`Recent locations`}
          className="flex h-[min(440px,62vh)] flex-col gap-1 overflow-auto p-1.5"
        >
          {items.length > 0 ? (
            items.map((entry, idx) => {
              const isSelected = idx === activeIndex;
              const dedented = dedentSnippetLines(entry.loc.snippet);
              return (
                <button
                  key={`${entry.loc.path}:${entry.loc.line}:${entry.loc.time}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-recent-location={`${entry.loc.path}:${entry.loc.line}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    setIndex(idx);
                    if (event.detail >= 2) open(entry);
                  }}
                  className={cn(
                    "flex w-full shrink-0 flex-col gap-1 rounded-md px-2.5 py-1.5 text-left transition-colors",
                    isSelected ? selectedCardClass : "hover:bg-foreground/6",
                  )}
                >
                  <div data-location-header className="flex items-center gap-2 text-xs">
                    <FileIcon path={entry.loc.path} />
                    <span className="shrink-0 font-semibold text-foreground" dir="ltr">
                      <HighlightedText text={entry.name} indices={entry.nameIndices} />
                    </span>
                    {entry.dir && (
                      <span className="min-w-0 truncate text-2xs text-muted-foreground" dir="ltr">
                        {entry.dir}
                      </span>
                    )}
                    {entry.isChanged && (
                      <span className="ml-auto shrink-0 text-3xs text-info">{gt`changed`}</span>
                    )}
                    <span
                      className={cn(
                        "shrink-0 text-3xs text-muted-foreground tabular-nums",
                        !entry.isChanged && "ml-auto",
                      )}
                    >
                      {formatLocationAge(entry.loc.time, now, gt)}
                    </span>
                  </div>
                  <Suspense
                    fallback={
                      <LocationSnippetLines
                        lines={dedented}
                        start={entry.loc.snippetStart}
                        caret={entry.loc.line}
                      />
                    }
                  >
                    <HighlightedLocationSnippet
                      path={entry.loc.path}
                      lines={dedented}
                      start={entry.loc.snippetStart}
                      caret={entry.loc.line}
                      theme={highlightTheme}
                    />
                  </Suspense>
                </button>
              );
            })
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              {changedOnly ? gt`No changed locations` : gt`No recent locations`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
