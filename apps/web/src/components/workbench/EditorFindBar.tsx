import { useGT } from "gt-react";
import { ArrowDown, ArrowUp, ChevronDown, Filter, Search, X } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { selectWorkbenchSearchHistory, useDiffPanelStore } from "~/diffPanelStore";
import { cn, isMacPlatform } from "~/lib/utils";
import { Menu, MenuCheckboxItem, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tool } from "./common";
import { SearchOptionToggle } from "./workbenchSearchParts";

export interface EditorFindState {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regex: boolean;
  readonly inChanges: boolean;
}

export function EditorFindBar({
  state,
  seq,
  matchCount,
  activeIndex,
  capped,
  error,
  hasChanges,
  onChange,
  onStep,
  onClose,
  onFocusEditor,
}: {
  readonly state: EditorFindState;
  readonly seq: number;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly capped: boolean;
  readonly error: string | null;
  readonly hasChanges: boolean;
  readonly onChange: (patch: Partial<EditorFindState>) => void;
  readonly onStep: (delta: 1 | -1) => void;
  readonly onClose: () => void;
  readonly onFocusEditor: () => void;
}) {
  const gt = useGT();
  const isMac = isMacPlatform(navigator.platform);
  const history = useDiffPanelStore((s) => selectWorkbenchSearchHistory(s, "findInFile"));
  const inputRef = useRef<HTMLInputElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus and select the find input whenever the bar opens or ⌘F is pressed again.
  useLayoutEffect(() => {
    if (seq < 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [seq]);

  const invalid = Boolean(error);
  const none = Boolean(state.query) && !invalid && matchCount === 0;
  const counter = invalid
    ? gt`Bad regex`
    : !state.query
      ? ""
      : matchCount === 0
        ? gt`0 results`
        : `${activeIndex + 1}/${matchCount}${capped ? "+" : ""}`;

  function remember() {
    if (state.query.trim()) {
      useDiffPanelStore.getState().rememberSearchQuery("findInFile", state.query);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      remember();
      onClose();
      return;
    }
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.key === "Enter" && mod && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!state.query) onClose();
      else {
        remember();
        onFocusEditor();
      }
      return;
    }
    if (
      event.key === "Enter" ||
      event.key === "F3" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowUp"
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") remember();
      const backwards = event.key === "ArrowUp" || (event.shiftKey && event.key !== "ArrowDown");
      onStep(backwards ? -1 : 1);
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      if (event.code === "KeyC") {
        event.preventDefault();
        onChange({ caseSensitive: !state.caseSensitive });
      } else if (event.code === "KeyW") {
        event.preventDefault();
        onChange({ wholeWord: !state.wholeWord });
      } else if (event.code === "KeyX") {
        event.preventDefault();
        onChange({ regex: !state.regex });
      }
    }
  }

  return (
    <div
      data-workbench-find-bar
      role="search"
      aria-label={gt`Find in file`}
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-(--code-gutter) px-2 py-1 text-xs"
    >
      <div
        className={cn(
          "flex h-7 min-w-[200px] flex-1 max-w-[360px] items-center gap-1 rounded-sm border bg-background px-1.5 focus-within:border-primary",
          invalid || none ? "border-error/70 focus-within:border-error" : "border-border",
        )}
      >
        <Menu>
          <MenuTrigger
            aria-label={gt`Recent searches`}
            render={
              <button
                type="button"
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
                <MenuItem key={item} onClick={() => onChange({ query: item })}>
                  <span className="max-w-64 truncate font-mono text-xs" dir="ltr">
                    {item}
                  </span>
                </MenuItem>
              ))
            )}
          </MenuPopup>
        </Menu>
        <input
          ref={inputRef}
          value={state.query}
          spellCheck={false}
          autoComplete="off"
          aria-label={gt`Find`}
          placeholder={gt`Find`}
          onChange={(event) => onChange({ query: event.target.value })}
          onKeyDown={handleKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <SearchOptionToggle
            label={gt`Match Case`}
            shortcut={isMac ? "⌥C" : "Alt+C"}
            glyph="Aa"
            pressed={state.caseSensitive}
            onToggle={() => onChange({ caseSensitive: !state.caseSensitive })}
          />
          <SearchOptionToggle
            label={gt`Words`}
            shortcut={isMac ? "⌥W" : "Alt+W"}
            glyph="W"
            pressed={state.wholeWord}
            onToggle={() => onChange({ wholeWord: !state.wholeWord })}
          />
          <SearchOptionToggle
            label={gt`Regex`}
            shortcut={isMac ? "⌥X" : "Alt+X"}
            glyph=".*"
            pressed={state.regex}
            onToggle={() => onChange({ regex: !state.regex })}
          />
        </div>
      </div>

      <span
        data-find-count
        aria-live="polite"
        className={cn(
          "min-w-[5ch] px-1 text-2xs tabular-nums whitespace-nowrap",
          none || invalid ? "text-error" : "text-muted-foreground",
        )}
      >
        {counter}
      </span>

      <div className="flex items-center gap-0.5">
        <Tool
          icon={ArrowUp}
          label={gt`Previous occurrence`}
          shortcut={isMac ? "⇧↵" : "Shift+Enter"}
          disabled={matchCount === 0}
          onClick={() => onStep(-1)}
        />
        <Tool
          icon={ArrowDown}
          label={gt`Next occurrence`}
          shortcut={isMac ? "↵" : "Enter"}
          disabled={matchCount === 0}
          onClick={() => onStep(1)}
        />
        {hasChanges && (
          <Menu>
            <MenuTrigger
              aria-label={gt`Filter search results`}
              render={
                <button
                  type="button"
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded hover:bg-foreground/10",
                    state.inChanges
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                />
              }
            >
              <Filter className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuCheckboxItem
                checked={state.inChanges}
                onCheckedChange={(checked) => onChange({ inChanges: checked })}
              >
                {gt`Search in changes`}
              </MenuCheckboxItem>
            </MenuPopup>
          </Menu>
        )}
        <Tool
          icon={X}
          label={gt`Close find bar`}
          shortcut="Esc"
          onClick={() => {
            remember();
            onClose();
          }}
        />
      </div>
    </div>
  );
}
