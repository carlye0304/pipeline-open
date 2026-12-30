import { getFiletypeFromFileName, type ThemedToken } from "@pierre/diffs";
import { useGT } from "gt-react";
import { Suspense, use, useLayoutEffect, useRef } from "react";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useCodeTheme } from "./codeThemes";
import { client, type WorkspaceProps } from "./common";

export function HighlightedText({
  text,
  indices,
  className,
}: {
  readonly text: string;
  readonly indices: readonly number[];
  readonly className?: string;
}) {
  if (!indices.length) return <span className={className}>{text}</span>;
  const set = new Set(indices);
  const parts: React.ReactNode[] = [];
  let start = 0;
  let inMatch = set.has(0);
  for (let i = 1; i <= text.length; i++) {
    const nextMatch = i < text.length && set.has(i);
    if (i === text.length || nextMatch !== inMatch) {
      const slice = text.slice(start, i);
      parts.push(
        inMatch ? (
          <mark key={start} className="rounded-xs bg-warning/30 font-semibold text-foreground">
            {slice}
          </mark>
        ) : (
          <span key={start}>{slice}</span>
        ),
      );
      start = i;
      inMatch = nextMatch;
    }
  }
  return <span className={className}>{parts}</span>;
}

export interface TextRange {
  readonly from: number;
  readonly to: number;
}

export function MatchHighlightText({
  text,
  ranges,
  tokens,
  className,
}: {
  readonly text: string;
  readonly ranges: readonly TextRange[];
  readonly tokens?: readonly ThemedToken[] | undefined;
  readonly className?: string;
}) {
  if (!ranges.length) {
    if (!tokens?.length) return <span className={className}>{text}</span>;
    return (
      <span className={className}>
        {tokens.map((token) => (
          <span key={token.offset} style={token.color ? { color: token.color } : undefined}>
            {token.content}
          </span>
        ))}
      </span>
    );
  }
  const normalized = ranges
    .map((r) => ({ from: Math.max(0, r.from), to: Math.min(text.length, r.to) }))
    .filter((r) => r.to > r.from)
    .toSorted((a, b) => a.from - b.from);

  const flatTokens: Array<{
    readonly content: string;
    readonly color: string | undefined;
    readonly start: number;
    readonly end: number;
  }> = [];
  if (tokens?.length) {
    let cursor = 0;
    for (const token of tokens) {
      flatTokens.push({
        content: token.content,
        color: token.color,
        start: cursor,
        end: cursor + token.content.length,
      });
      cursor += token.content.length;
    }
  } else {
    flatTokens.push({ content: text, color: undefined, start: 0, end: text.length });
  }

  function renderSlice(from: number, to: number, keyPrefix: string) {
    const out: React.ReactNode[] = [];
    for (const tok of flatTokens) {
      if (tok.end <= from || tok.start >= to) continue;
      const s = Math.max(from, tok.start);
      const e = Math.min(to, tok.end);
      out.push(
        <span key={`${keyPrefix}:${s}`} style={tok.color ? { color: tok.color } : undefined}>
          {text.slice(s, e)}
        </span>,
      );
    }
    return out;
  }

  const parts: React.ReactNode[] = [];
  let pos = 0;
  for (const range of normalized) {
    if (range.from > pos) {
      parts.push(...renderSlice(pos, range.from, `t:${pos}`));
    }
    const start = Math.max(pos, range.from);
    if (range.to > start) {
      parts.push(
        <mark key={`m:${start}`} className="rounded-xs bg-warning/35 text-foreground">
          {text.slice(start, range.to)}
        </mark>,
      );
      pos = range.to;
    }
  }
  if (pos < text.length) {
    parts.push(...renderSlice(pos, text.length, `end:${pos}`));
  }
  return <span className={className}>{parts}</span>;
}

const SYMBOL_BADGE_META: Record<string, readonly [string, string]> = {
  Function: ["F", "bg-info/20 text-info"],
  Method: ["M", "bg-info/20 text-info"],
  Class: ["C", "bg-warning/20 text-warning"],
  Interface: ["I", "bg-success/20 text-success"],
  Type: ["T", "bg-primary/20 text-primary"],
  Enum: ["E", "bg-warning/25 text-warning"],
  Struct: ["S", "bg-warning/20 text-warning"],
  Trait: ["T", "bg-success/20 text-success"],
  Const: ["K", "bg-primary/15 text-primary"],
  Variable: ["V", "bg-muted text-muted-foreground"],
  Namespace: ["N", "bg-muted text-muted-foreground"],
  Mod: ["M", "bg-muted text-muted-foreground"],
};

export function SymbolBadge({ kind }: { readonly kind?: string | undefined }) {
  const [letter, tone] = (kind ? SYMBOL_BADGE_META[kind] : undefined) ?? [
    "S",
    "bg-muted text-muted-foreground",
  ];
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-full font-sans text-4xs leading-none font-bold select-none",
        tone,
      )}
    >
      {letter}
    </span>
  );
}

export function SearchOptionToggle({
  label,
  shortcut,
  glyph,
  pressed,
  onToggle,
}: {
  readonly label: string;
  readonly shortcut: string;
  readonly glyph: string;
  readonly pressed: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <SharedTooltipTrigger
      label={`${label} (${shortcut})`}
      render={
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggle}
          className={cn(
            "flex h-5 min-w-5 shrink-0 items-center justify-center rounded-xs px-1 font-mono text-3xs font-semibold transition-colors",
            pressed
              ? "bg-primary/18 text-primary ring-1 ring-primary/40"
              : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
          )}
        >
          {glyph}
        </button>
      }
    />
  );
}

function tokenizePreviewSlice(
  highlighter: Awaited<ReturnType<typeof getSyntaxHighlighterPromise>>,
  code: string,
  lang: ReturnType<typeof getFiletypeFromFileName>,
  theme: string,
): readonly (readonly ThemedToken[])[] {
  if (!code) return [];
  try {
    return highlighter.codeToTokens(code, { lang, theme }).tokens;
  } catch {
    return [];
  }
}

function CodePreviewBody({
  path,
  head,
  line,
  highlightRange,
  onOpenLine,
}: {
  readonly path: string;
  readonly head: string;
  readonly line: number;
  readonly highlightRange?: TextRange | null | undefined;
  readonly onOpenLine?: ((line: number) => void) | undefined;
}) {
  const { highlight: theme } = useCodeTheme();
  const lang = getFiletypeFromFileName(path);
  const highlighter = use(getSyntaxHighlighterPromise(lang, theme));
  const scrollerRef = useRef<HTMLDivElement>(null);
  const allLines = head.split(/\r?\n/);
  const clampedLine = Math.max(1, Math.min(line, allLines.length));
  const startLine = Math.max(1, clampedLine - 40);
  const endLine = Math.min(allLines.length, clampedLine + 40);
  const sliceLines = allLines.slice(startLine - 1, endLine);
  const tokenLines = tokenizePreviewSlice(highlighter, sliceLines.join("\n"), lang, theme);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Center the preview viewport on the active search result line.
  useLayoutEffect(() => {
    if (!path || clampedLine <= 0) return;
    const box = scrollerRef.current;
    const focus = box?.querySelector<HTMLElement>("[data-preview-focus-line]");
    if (box && focus) {
      box.scrollTop = Math.max(0, focus.offsetTop - box.clientHeight * 0.38);
    }
  }, [path, clampedLine]);

  return (
    <div
      ref={scrollerRef}
      data-workbench-code-preview={path}
      dir="ltr"
      className="relative min-h-0 flex-1 overflow-auto bg-background py-1 font-mono text-xs leading-5 select-text [tab-size:2]"
    >
      <div className="w-max min-w-full">
        {sliceLines.map((text, idx) => {
          const lineNo = startLine + idx;
          const isFocus = lineNo === clampedLine;
          return (
            <div
              key={lineNo}
              data-preview-focus-line={isFocus ? "true" : undefined}
              onDoubleClick={() => onOpenLine?.(lineNo)}
              className={cn(
                "flex h-5 items-center pr-4 whitespace-pre",
                isFocus ? "bg-(--code-active)" : "hover:bg-foreground/[0.03]",
                onOpenLine && "cursor-pointer",
              )}
            >
              <span className="sticky left-0 w-12 shrink-0 border-r border-border/60 bg-(--code-gutter) pr-2.5 text-right text-2xs text-muted-foreground tabular-nums select-none">
                {lineNo}
              </span>
              <span className="pl-3">
                <MatchHighlightText
                  text={text || " "}
                  ranges={isFocus && highlightRange ? [highlightRange] : []}
                  tokens={tokenLines[idx]}
                />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CodePreviewPane({
  path,
  line,
  highlightRange,
  onOpenLine,
  data,
  projectId,
  environmentId,
}: WorkspaceProps & {
  readonly path: string | null;
  readonly line: number;
  readonly highlightRange?: TextRange | null | undefined;
  readonly onOpenLine?: ((line: number) => void) | undefined;
}) {
  const gt = useGT();
  const { style, id } = useCodeTheme();
  const doc = useEnvironmentQuery(
    path
      ? client.document({
          environmentId,
          input: { projectId, snapshot: data.snapshot, path },
        })
      : null,
  );
  if (!path) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-background text-xs text-muted-foreground">
        {gt`Nothing to preview`}
      </div>
    );
  }
  const slash = path.lastIndexOf("/");
  const fileName = slash < 0 ? path : path.slice(slash + 1);
  const directory = slash < 0 ? "" : path.slice(0, slash);
  return (
    <div
      data-code-theme={id}
      style={style}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-t border-b border-border bg-(--code-gutter) px-3 text-2xs">
        <span className="shrink-0 font-medium text-foreground" dir="ltr">
          {fileName}
        </span>
        {directory && (
          <span className="min-w-0 truncate text-muted-foreground" dir="ltr">
            {directory}
          </span>
        )}
      </div>
      {doc.data ? (
        <Suspense
          fallback={<div className="p-3 text-xs text-muted-foreground">{gt`Loading…`}</div>}
        >
          <CodePreviewBody
            path={path}
            head={doc.data.head}
            line={line}
            highlightRange={highlightRange}
            onOpenLine={onOpenLine}
          />
        </Suspense>
      ) : (
        <div className="p-3 text-xs text-muted-foreground">
          {doc.error ? gt`File unavailable or too large to preview.` : gt`Loading…`}
        </div>
      )}
    </div>
  );
}
