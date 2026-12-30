import { getFiletypeFromFileName, type ThemedToken } from "@pierre/diffs";
import {
  findInDocumentMatches,
  foldRanges,
  workbenchRows,
  type DiffMode,
  type DocumentMatch,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type {
  CodeLocation,
  WorkbenchDocument,
  InspectRequest,
  Inspection,
} from "@t3tools/contracts/pipelineReadingPath";
import { serializeCodeBlockToMarkdown } from "@t3tools/shared/markdownClipboard";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { ChevronDown, ChevronRight, Plus, AtSign, User } from "lucide-react";
import { useGT } from "gt-react";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCodeTheme } from "./codeThemes";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { useEnvironmentQuery } from "~/state/query";
import { cn } from "~/lib/utils";
import { client, type WorkspaceProps } from "./common";
import { EditorFindBar, type EditorFindState } from "./EditorFindBar";
import { Usages } from "./Lookup";

type Row = ReturnType<typeof workbenchRows>[number];
type Request = {
  operation: typeof InspectRequest.Type.operation;
  line: number;
  column: number;
  x: number;
  y: number;
};
interface Props extends WorkspaceProps {
  path: string;
  doc: WorkbenchDocument;
  mode: Exclude<DiffMode, "preview">;
  focus: { line: number; column: number; jump?: number };
  findBar: {
    readonly open: boolean;
    readonly seq: number;
    readonly stepRequest: { readonly delta: 1 | -1; readonly seq: number };
    readonly state: EditorFindState;
    readonly onChange: (patch: Partial<EditorFindState>) => void;
    readonly onClose: () => void;
  };
  onPick: (location: CodeLocation, from: { line: number; column: number }) => void;
  onFind: (name: string) => void;
  onInsert: ((text: string) => boolean) | undefined;
}

type TokenCacheEntry = {
  readonly code: string;
  readonly tokens: readonly (readonly ThemedToken[])[];
};
const tokenCache = new Map<string, TokenCacheEntry>();
let tokenCacheChars = 0;
const MAX_TOKEN_CACHE_ENTRIES = 24;
const MAX_TOKEN_CACHE_CHARS = 2_000_000;

function tokenizeLines(
  highlighter: Awaited<ReturnType<typeof getSyntaxHighlighterPromise>>,
  cacheKey: string,
  code: string,
  lang: ReturnType<typeof getFiletypeFromFileName>,
  theme: string,
): readonly (readonly ThemedToken[])[] {
  if (!code) return [];
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.code === code) {
    tokenCache.delete(cacheKey);
    tokenCache.set(cacheKey, hit);
    return hit.tokens;
  }
  let tokens: readonly (readonly ThemedToken[])[];
  try {
    tokens = highlighter.codeToTokens(code, { lang, theme }).tokens;
  } catch {
    return [];
  }
  if (code.length <= MAX_TOKEN_CACHE_CHARS) {
    if (hit) {
      tokenCache.delete(cacheKey);
      tokenCacheChars -= hit.code.length;
    }
    tokenCache.set(cacheKey, { code, tokens });
    tokenCacheChars += code.length;
    while (tokenCache.size > MAX_TOKEN_CACHE_ENTRIES || tokenCacheChars > MAX_TOKEN_CACHE_CHARS) {
      const oldestKey = tokenCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = tokenCache.get(oldestKey)!;
      tokenCache.delete(oldestKey);
      tokenCacheChars -= oldest.code.length;
    }
  }
  return tokens;
}

function estimatedScrollTop(line: number) {
  return Math.max(0, (line - 1) * 22 - 280);
}

type Hunk = WorkbenchDocument["hunks"][number];
type HunkRange = Hunk["additions"][number];
const hunkRangeIndex = new WeakMap<
  Hunk,
  {
    readonly additions: ReadonlyMap<number, readonly HunkRange[]>;
    readonly deletions: ReadonlyMap<number, readonly HunkRange[]>;
  }
>();

function indexRangesByLine(items: readonly HunkRange[]) {
  const byLine = new Map<number, HunkRange[]>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    let list = byLine.get(item.line);
    if (!list) {
      list = [];
      byLine.set(item.line, list);
    }
    list.push(item);
  }
  return byLine;
}

function hunkRangesForLine(hunk: Hunk | undefined, old: boolean, line: number) {
  if (!hunk) return undefined;
  let indexed = hunkRangeIndex.get(hunk);
  if (!indexed) {
    indexed = {
      additions: indexRangesByLine(hunk.additions),
      deletions: indexRangesByLine(hunk.deletions),
    };
    hunkRangeIndex.set(hunk, indexed);
  }
  return (old ? indexed.deletions : indexed.additions).get(line);
}

function visibleWindow<T extends { readonly top: number; readonly height: number }>(
  items: readonly T[],
  minBottom: number,
  maxTop: number,
): readonly T[] {
  const len = items.length;
  if (len === 0) return items;
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = items[mid]!;
    if (item.top + item.height < minBottom) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;
  hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid]!.top <= maxTop) lo = mid + 1;
    else hi = mid;
  }
  return items.slice(start, lo);
}

function Tokens({
  tokens,
  activeColumn,
  row,
  findMatches,
  activeMatch,
  inspect,
  leave,
}: {
  tokens: readonly ThemedToken[] | undefined;
  row: Row;
  activeColumn: number | undefined;
  findMatches: readonly DocumentMatch[] | undefined;
  activeMatch: DocumentMatch | undefined;
  inspect: (op: Request["operation"], col: number, rect: DOMRect) => void;
  leave: () => void;
}) {
  const ranges = hunkRangesForLine(row.hunk, row.old, row.line);
  let start = 0;
  const parts: React.ReactNode[] = [];

  function pushFindSliced(
    text: string,
    offset: number,
    color: string | undefined,
    symbol: boolean,
    column: number,
    changed: boolean | undefined,
  ) {
    if (!findMatches?.length) {
      parts.push(
        <span
          key={offset}
          style={{ color }}
          data-symbol={symbol ? text : undefined}
          data-column={symbol ? column : undefined}
          className={cn(
            symbol &&
              activeColumn === column &&
              "rounded-identifier bg-primary/20 ring-1 ring-primary/40",
            changed && activeColumn !== column && (row.old ? "bg-error/20" : "bg-success/20"),
            symbol && "cursor-pointer hover:underline hover:underline-offset-2",
          )}
          onPointerEnter={
            symbol
              ? (event) => inspect("hover", column, event.currentTarget.getBoundingClientRect())
              : undefined
          }
          onPointerLeave={symbol ? leave : undefined}
          onClick={
            symbol
              ? (event) => {
                  if (!window.getSelection()?.toString())
                    inspect("definition", column, event.currentTarget.getBoundingClientRect());
                }
              : undefined
          }
        >
          {text}
        </span>,
      );
      return;
    }
    const end = offset + text.length;
    const cuts = new Set<number>([offset, end]);
    for (const m of findMatches) {
      if (m.to <= offset || m.from >= end) continue;
      cuts.add(Math.max(offset, m.from));
      cuts.add(Math.min(end, m.to));
    }
    const points = [...cuts].toSorted((a, b) => a - b);
    for (let i = 0; i < points.length - 1; i++) {
      const s = points[i]!;
      const e = points[i + 1]!;
      const hit = findMatches.find((m) => m.from <= s && m.to >= e);
      const isCurrentHit = hit !== undefined && hit === activeMatch;
      parts.push(
        <span
          key={s}
          style={hit ? undefined : { color }}
          data-symbol={symbol && s === offset ? text : undefined}
          data-column={symbol && s === offset ? column : undefined}
          data-find-match={hit ? (isCurrentHit ? "active" : "true") : undefined}
          className={cn(
            symbol &&
              activeColumn === column &&
              "rounded-identifier bg-primary/20 ring-1 ring-primary/40",
            isCurrentHit
              ? "rounded-xs bg-primary/35 text-foreground ring-1 ring-primary/70"
              : hit
                ? "rounded-xs bg-warning/35 text-foreground"
                : changed && activeColumn !== column && (row.old ? "bg-error/20" : "bg-success/20"),
            symbol && "cursor-pointer hover:underline hover:underline-offset-2",
          )}
          onPointerEnter={
            symbol
              ? (event) => inspect("hover", column, event.currentTarget.getBoundingClientRect())
              : undefined
          }
          onPointerLeave={symbol ? leave : undefined}
          onClick={
            symbol
              ? (event) => {
                  if (!window.getSelection()?.toString())
                    inspect("definition", column, event.currentTarget.getBoundingClientRect());
                }
              : undefined
          }
        >
          {text.slice(s - offset, e - offset)}
        </span>,
      );
    }
  }

  for (const token of tokens?.length ? tokens : [{ content: row.text, color: undefined }]) {
    for (const match of token.content.matchAll(/[\p{L}_$][\p{L}\d_$]*|[^\p{L}_$]+/gu)) {
      const word = match[0],
        column = start + 1;
      const changed = ranges?.some((item) => item.from < start + word.length && item.to > start);
      const symbol = !row.old && /^[\p{L}_$]/u.test(word);
      pushFindSliced(word, start, token.color, symbol, column, changed);
      start += word.length;
    }
  }
  return <>{parts}</>;
}

function InspectionPopup({
  request,
  info,
  path,
  workspace,
  onFind,
  onPick,
  onClose,
}: {
  request: Request;
  info: Inspection;
  path: string;
  workspace: WorkspaceProps;
  onFind: Props["onFind"];
  onPick: (hit: CodeLocation) => void;
  onClose: () => void;
}) {
  const { x, y, operation, column, line } = request;
  const target = info.definition;
  const jump =
    operation === "definition" &&
    target &&
    (target.path !== path || target.line !== line || target.column !== column)
      ? target
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resolve the server definition into a navigation event.
  useEffect(() => {
    if (jump) onPick(jump);
  }, [jump, onPick]);
  if (jump) return null;
  if (operation === "hover")
    return info.signature ? (
      <div
        role="tooltip"
        data-quickdoc
        style={{
          left: Math.max(8, Math.min(x, window.innerWidth - 460)),
          top: Math.min(y, window.innerHeight - 190),
        }}
        className="pointer-events-none fixed z-[150] max-h-44 w-max max-w-[min(450px,90vw)] overflow-hidden rounded-md bg-popover px-3 py-2 text-xs text-popover-foreground shadow-xl"
      >
        <div className="mb-1 truncate text-2xs text-muted-foreground" dir="ltr">
          {target?.path ?? path}
        </div>
        <div className="font-mono break-words whitespace-pre-wrap">{info.signature}</div>
        {info.documentation && (
          <div className="mt-1 text-muted-foreground">{info.documentation}</div>
        )}
      </div>
    ) : null;
  return (
    <Usages
      {...workspace}
      currentPath={path}
      onFind={onFind}
      info={info}
      x={x}
      y={y}
      onPick={onPick}
      onClose={onClose}
    />
  );
}

export function Editor({
  path,
  doc,
  mode,
  focus,
  findBar,
  onPick,
  onInsert,
  onFind,
  data,
  projectId,
  environmentId,
}: Props) {
  const gt = useGT();
  const { highlight: theme, style, id } = useCodeTheme();
  const lang = getFiletypeFromFileName(path);
  const highlighter = use(getSyntaxHighlighterPromise(lang, theme));
  const [request, setRequest] = useState<Request | null>(null);
  const timer = useRef<number | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel delayed QuickDoc requests on unmount.
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const input = { path, projectId, snapshot: data.snapshot };
  const result = useEnvironmentQuery(
    request
      ? client.inspect({
          environmentId,
          input: {
            ...input,
            operation: request.operation,
            line: request.line,
            column: request.column,
          },
        })
      : null,
  );
  const vision = useEnvironmentQuery(
    doc.head
      ? client.inspect({
          environmentId,
          input: { ...input, operation: "vision", line: 1, column: 1 },
        })
      : null,
  );
  const [pointer, setPointer] = useState({ line: focus.line, column: focus.column });
  const [folded, setFolded] = useState(new Set<number>());
  const [peek, setPeek] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(() => estimatedScrollTop(focus.line));
  const [findIndex, setFindIndex] = useState(0);
  const [findScrollSeq, setFindScrollSeq] = useState(0);
  const [lastFindQueryKey, setLastFindQueryKey] = useState("");
  const [lastFindStepSeq, setLastFindStepSeq] = useState(findBar.stepRequest.seq);
  const focusKey = `${focus.line}:${focus.column}:${focus.jump ?? 0}`;
  const [lastFocusKey, setLastFocusKey] = useState(focusKey);
  const lastScrolledFocusKey = useRef<string | null>(null);
  const lastScrolledFindSeq = useRef(0);
  const headTokens = tokenizeLines(
    highlighter,
    `${theme}\0${lang}\0head\0${path}`,
    doc.head,
    lang,
    theme,
  );
  const baseTokens =
    mode === "unified"
      ? tokenizeLines(highlighter, `${theme}\0${lang}\0base\0${path}`, doc.base, lang, theme)
      : [];
  const hints = new Map(vision.data?.vision.map((item) => [item.line, item]));
  const lines = doc.head.split(/\r?\n/);
  const base = doc.base.split(/\r?\n/);
  const digits = Math.max(3, String(lines.length).length);
  const gutter = { gridTemplateColumns: "20px " + digits + "ch 16px 6px" };
  const folds = foldRanges(lines);
  const rows = workbenchRows(doc, mode);
  const changedLineSet =
    findBar.open && findBar.state.inChanges && doc.hunks.length > 0
      ? (() => {
          const set = new Set<number>();
          for (const hunk of doc.hunks) {
            for (let i = 0; i < Math.max(1, hunk.added); i++) {
              set.add(Math.min(hunk.first + i, lines.length));
            }
          }
          return set;
        })()
      : null;
  const findResult = findBar.open
    ? findInDocumentMatches(lines, {
        query: findBar.state.query,
        caseSensitive: findBar.state.caseSensitive,
        wholeWord: findBar.state.wholeWord,
        regex: findBar.state.regex,
        changedLines: changedLineSet,
      })
    : { matches: [] as readonly DocumentMatch[], error: null, capped: false };
  const findQueryKey = findBar.open
    ? JSON.stringify([
        path,
        findBar.state.query,
        findBar.state.caseSensitive,
        findBar.state.wholeWord,
        findBar.state.regex,
        findBar.state.inChanges,
      ])
    : "";
  if (findQueryKey !== lastFindQueryKey) {
    setLastFindQueryKey(findQueryKey);
    if (findResult.matches.length > 0) {
      const nearest = findResult.matches.findIndex((m) => m.line >= pointer.line);
      const nextIdx = nearest >= 0 ? nearest : 0;
      setFindIndex(nextIdx);
      setFindScrollSeq((n) => n + 1);
      const hitLine = findResult.matches[nextIdx]!.line;
      if (folded.size) {
        setFolded(
          new Set([...folded].filter((n) => n >= hitLine || (folds.get(n) ?? 0) <= hitLine)),
        );
      }
    } else {
      setFindIndex(0);
    }
  }
  const activeFindIndex =
    findResult.matches.length > 0
      ? ((findIndex % findResult.matches.length) + findResult.matches.length) %
        findResult.matches.length
      : -1;
  const activeFindMatch = activeFindIndex >= 0 ? findResult.matches[activeFindIndex] : undefined;
  if (findBar.stepRequest.seq !== lastFindStepSeq) {
    setLastFindStepSeq(findBar.stepRequest.seq);
    if (findBar.open && findResult.matches.length > 0) {
      const count = findResult.matches.length;
      const nextIdx =
        ((((activeFindIndex < 0 ? 0 : activeFindIndex) + findBar.stepRequest.delta) % count) +
          count) %
        count;
      setFindIndex(nextIdx);
      setFindScrollSeq((n) => n + 1);
      const hit = findResult.matches[nextIdx]!;
      setPointer({ line: hit.line, column: hit.from + 1 });
      if (folded.size) {
        setFolded(
          new Set([...folded].filter((n) => n >= hit.line || (folds.get(n) ?? 0) <= hit.line)),
        );
      }
    }
  }
  const matchesByLine = new Map<number, DocumentMatch[]>();
  if (findBar.open && findResult.matches.length > 0) {
    for (const match of findResult.matches) {
      let bucket = matchesByLine.get(match.line);
      if (!bucket) {
        bucket = [];
        matchesByLine.set(match.line, bucket);
      }
      bucket.push(match);
    }
  }
  if (focusKey !== lastFocusKey) {
    setLastFocusKey(focusKey);
    setPointer({ line: focus.line, column: focus.column });
    setPeek(null);
    setRequest(null);
    setScroll(estimatedScrollTop(focus.line));
    if (folded.size)
      setFolded(
        new Set([...folded].filter((n) => n >= focus.line || (folds.get(n) ?? 0) <= focus.line)),
      );
  }
  let skip = 0,
    total = 0;
  const positioned = [];
  for (const row of rows) {
    if (!row.old && row.line < skip) continue;
    if (mode !== "unified" && !row.old && folded.has(row.line)) skip = folds.get(row.line) ?? 0;
    const hint = row.old ? undefined : hints.get(row.line);
    const preview = !row.old && mode === "review" && peek === row.line ? row.hunk : undefined;
    const height = 22 + (preview ? 34 + Math.min(10, Math.max(1, preview.removed)) * 20 : 0);
    const top = total;
    total += height;
    positioned.push({ row, top, height, hint, preview });
  }
  const target =
    positioned.find(
      (entry) => !entry.row.old && entry.row.line === Math.min(focus.line, lines.length),
    )?.top ?? 0;
  const findTargetTop = activeFindMatch
    ? (positioned.find((entry) => !entry.row.old && entry.row.line === activeFindMatch.line)?.top ??
      null)
    : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Jump the virtualized viewport instantly on mount or explicit navigation.
  useLayoutEffect(() => {
    if (lastScrolledFocusKey.current === focusKey) return;
    lastScrolledFocusKey.current = focusKey;
    const el = viewport.current;
    if (el) el.scrollTop = Math.max(0, target - el.clientHeight * 0.34);
  }, [focusKey, target]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll the editor to the active Find-in-File match when the query or step changes.
  useLayoutEffect(() => {
    if (findScrollSeq === lastScrolledFindSeq.current) return;
    lastScrolledFindSeq.current = findScrollSeq;
    const el = viewport.current;
    if (el && findTargetTop !== null) {
      el.scrollTop = Math.max(0, findTargetTop - el.clientHeight * 0.34);
    }
  }, [findScrollSeq, findTargetTop]);
  function stepFindMatch(delta: 1 | -1) {
    const count = findResult.matches.length;
    if (count === 0) return;
    const nextIdx =
      ((((activeFindIndex < 0 ? 0 : activeFindIndex) + delta) % count) + count) % count;
    setFindIndex(nextIdx);
    setFindScrollSeq((n) => n + 1);
    const hit = findResult.matches[nextIdx]!;
    setPointer({ line: hit.line, column: hit.from + 1 });
    if (folded.size) {
      setFolded(
        new Set([...folded].filter((n) => n >= hit.line || (folds.get(n) ?? 0) <= hit.line)),
      );
    }
  }
  function leave() {
    window.clearTimeout(timer.current);
    setRequest((current) => (current?.operation === "hover" ? null : current));
  }
  function inspect(operation: Request["operation"], line: number, column: number, rect: DOMRect) {
    window.clearTimeout(timer.current);
    const next = { operation, line, column, x: rect.left, y: rect.bottom + 5 };
    if (operation === "hover") {
      if (!request || request.operation === "hover" || result.error)
        timer.current = window.setTimeout(() => setRequest(next), 150);
    } else {
      setPointer({ line, column });
      if (
        result.error &&
        request?.operation === operation &&
        request.line === line &&
        request.column === column
      ) {
        result.refresh();
      }
      setRequest(next);
    }
  }
  const visible = visibleWindow(positioned, scroll - 350, scroll + 2200);
  return (
    <div
      data-code-theme={id}
      style={style}
      className="flex min-h-0 flex-1 flex-col bg-background text-foreground"
    >
      {findBar.open && (
        <EditorFindBar
          state={findBar.state}
          seq={findBar.seq}
          matchCount={findResult.matches.length}
          activeIndex={Math.max(0, activeFindIndex)}
          capped={findResult.capped}
          error={findResult.error}
          hasChanges={doc.hunks.length > 0}
          onChange={findBar.onChange}
          onStep={stepFindMatch}
          onClose={findBar.onClose}
          onFocusEditor={() => viewport.current?.focus({ preventScroll: true })}
        />
      )}
      <div
        ref={viewport}
        tabIndex={-1}
        data-workbench-editor={path}
        data-mode={mode}
        data-line={focus.line}
        dir="ltr"
        className="relative min-h-0 flex-1 overflow-auto bg-background font-mono text-xs leading-5.5 outline-none select-text [tab-size:2]"
        onScroll={(event) => {
          setScroll(event.currentTarget.scrollTop);
          leave();
        }}
      >
        <div
          className="w-max min-w-full"
          style={{ height: total + 60, paddingTop: visible[0]?.top ?? 0 }}
        >
          {visible.map(({ row, hint, preview }) => {
            const { line, old, hunk } = row;
            const fold = old ? undefined : folds.get(line);
            const indent = row.text.match(/^[ \t]*/)?.[0].replaceAll("\t", "  ").length ?? 0;
            const active = !old && pointer.line === line;
            const baseText = preview
              ? base.slice(preview.oldFirst - 1, preview.oldFirst - 1 + preview.removed).join("\n")
              : "";
            return (
              <div key={(old ? "-" : "+") + line}>
                <div
                  data-source-line={old ? undefined : line}
                  data-base-line={old ? line : undefined}
                  className={cn(
                    "group/line flex h-[22px] items-center whitespace-pre [--line-bg:var(--background)] bg-(--line-bg) hover:[--line-bg:color-mix(in_srgb,var(--contrast-foreground)_4%,var(--background))]",
                    active && "[--line-bg:var(--code-active)] hover:[--line-bg:var(--code-active)]",
                    !active &&
                      mode === "unified" &&
                      hunk &&
                      (old
                        ? "[--line-bg:color-mix(in_srgb,var(--error)_10%,var(--background))]"
                        : hunk.added > 0 &&
                          "[--line-bg:color-mix(in_srgb,var(--success)_10%,var(--background))]"),
                  )}
                >
                  <div
                    data-line-gutter
                    style={gutter}
                    className={cn(
                      "sticky left-0 z-[1] grid h-full shrink-0 items-center border-r border-border px-1 text-2xs text-muted-foreground select-none",
                      active || (mode === "unified" && hunk)
                        ? "bg-(--line-bg)"
                        : "bg-(--code-gutter) group-hover/line:bg-(--line-bg)",
                    )}
                  >
                    <button
                      type="button"
                      aria-label={gt`Reference line ${{ line }}`}
                      className="flex size-5 items-center justify-center rounded opacity-0 group-hover/line:opacity-100 hover:bg-foreground/10 focus-visible:opacity-100"
                      onClick={() => onInsert?.(serializeComposerFileLink(path + ":" + line))}
                    >
                      <Plus className="size-3.5" />
                    </button>
                    <span data-line-number className="min-w-0 text-right tabular-nums">
                      {line}
                    </span>
                    <span className="flex w-4 justify-center">
                      {mode === "unified"
                        ? hunk && (
                            <span className={old ? "text-error" : "text-success"}>
                              {old ? "−" : hunk.added ? "+" : ""}
                            </span>
                          )
                        : fold && (
                            <button
                              type="button"
                              aria-label={gt`Toggle fold`}
                              aria-expanded={!folded.has(line)}
                              onClick={() => {
                                const next = new Set(folded);
                                if (next.has(line)) next.delete(line);
                                else next.add(line);
                                setFolded(next);
                              }}
                            >
                              {folded.has(line) ? (
                                <ChevronRight className="size-3" />
                              ) : (
                                <ChevronDown className="size-3" />
                              )}
                            </button>
                          )}
                    </span>
                    <span className="h-full w-1.5">
                      {hunk && mode === "review" && (
                        <button
                          type="button"
                          aria-label={gt`Show base at line ${{ line }}`}
                          aria-expanded={peek === line}
                          className="flex size-full items-center justify-end"
                          onClick={() => setPeek(peek === line ? null : line)}
                        >
                          <span
                            className={cn(
                              !hunk.added
                                ? "size-1.5 rounded-xs bg-workbench-deleted"
                                : hunk.removed
                                  ? "h-full w-[3px] bg-workbench-modified"
                                  : "h-full w-[3px] bg-workbench-added",
                            )}
                          />
                        </button>
                      )}
                    </span>
                  </div>
                  <span
                    className="relative h-full pl-3 pr-6"
                    onClick={(event) => {
                      if (
                        old ||
                        !(event.target instanceof Element) ||
                        event.target.closest("button,[data-symbol]")
                      )
                        return;
                      const cell = event.currentTarget;
                      const start =
                        cell.getBoundingClientRect().left +
                        Number.parseFloat(getComputedStyle(cell).paddingLeft);
                      setRequest(null);
                      setPointer({
                        line,
                        column: Math.max(1, Math.round((event.clientX - start) / 7.2) + 1),
                      });
                    }}
                  >
                    {indent >= 2 && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 left-3 bg-indent-guides select-none"
                        style={{ width: indent - (indent % 2) + "ch" }}
                      />
                    )}
                    <Tokens
                      row={row}
                      activeColumn={
                        !old && request?.line === line && request.operation !== "hover"
                          ? request.column
                          : undefined
                      }
                      findMatches={old ? undefined : matchesByLine.get(line)}
                      activeMatch={old ? undefined : activeFindMatch}
                      tokens={(old ? baseTokens : headTokens)[line - 1]}
                      leave={leave}
                      inspect={(op, column, rect) => inspect(op, line, column, rect)}
                    />
                    {hint && (
                      <span className="ml-5 inline-flex items-center gap-3 align-middle font-sans text-2xs text-muted-foreground select-none">
                        <button
                          type="button"
                          data-code-vision={hint.name}
                          className="hover:text-primary hover:underline"
                          onClick={(event) => {
                            const symbol = event.currentTarget
                              .closest("[data-source-line]")
                              ?.querySelector('[data-column="' + hint.column + '"]');
                            inspect(
                              "references",
                              line,
                              hint.column,
                              (symbol ?? event.currentTarget).getBoundingClientRect(),
                            );
                          }}
                        >{gt`Show usages`}</button>
                        {hint.author && (
                          <span className="inline-flex items-center gap-1">
                            <User className="size-3" />
                            {hint.author}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                  {mode !== "unified" && folded.has(line) && !old && (
                    <span className="ml-2 rounded bg-muted px-1 text-muted-foreground">…</span>
                  )}
                </div>
                {preview && (
                  <div
                    data-base-peek
                    className="ml-16 max-w-[75vw] rounded border border-border bg-muted/40 px-2"
                  >
                    <div className="flex h-8 items-center gap-4 font-sans text-xs text-muted-foreground">
                      {gt`Base · ${{ ref: data.baseRef }}`}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:text-foreground"
                        onClick={() =>
                          onInsert?.(
                            serializeComposerFileLink(path + ":" + preview.oldFirst) +
                              "\n" +
                              serializeCodeBlockToMarkdown(baseText, lang).trimEnd(),
                          )
                        }
                      >
                        <AtSign className="size-3" />
                        {gt`Quote`}
                      </button>
                    </div>
                    <div className="max-h-[200px] overflow-auto bg-error/5 leading-5 whitespace-pre">
                      {preview.removed ? baseText || " " : gt`New lines`}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {request && result.data && (
        <InspectionPopup
          info={result.data}
          request={request}
          workspace={{ data, projectId, environmentId }}
          onFind={onFind}
          path={path}
          onClose={() => setRequest(null)}
          onPick={(hit) => {
            setRequest(null);
            onPick(hit, request);
          }}
        />
      )}
      <footer className="flex h-6 shrink-0 items-center gap-2 border-t border-border bg-(--code-gutter) px-2 text-2xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate text-left" dir="rtl">
          <bdi dir="ltr">{path.split("/").join("  ›  ")}</bdi>
        </span>
        <span className="shrink-0">
          {gt`Ln ${{ line: pointer.line }}:${{ column: pointer.column }}`} ·{" "}
          {vision.data?.engine === "TypeScript" ? "LSP" : (vision.data?.engine ?? "…")}
        </span>
      </footer>
    </div>
  );
}
