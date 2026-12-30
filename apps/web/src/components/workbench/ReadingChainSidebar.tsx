import {
  activePinnedReadingChain,
  collectReadingChainBranchKeys,
  findReadingChainStepMatch,
  readingChainSliceKey,
  readingChainStepKey,
  type PinnedReadingChainState,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { ReadingChainKind, ReadingChainStep } from "@t3tools/contracts/pipelineReadingPath";
import { useGT } from "gt-react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ListTree,
  PinOff,
  Route,
  SquareFunction,
  Trash2,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tool } from "./common";

export interface ReadingChainOpenTarget {
  readonly path: string;
  readonly line: number;
  readonly service?: string;
  readonly kind: ReadingChainKind;
}

function ChainKindIcon({ kind, className }: { kind: ReadingChainKind; className?: string }) {
  return kind === "feature" ? (
    <ListTree className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />
  ) : (
    <Route className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />
  );
}

export function ReadingChainSidebar({
  pinnedState,
  activePath,
  activeLine,
  activeService,
  expandSeq,
  collapseSeq,
  locateSeq,
  onSelectChain,
  onUnpinChain,
  onClearChains,
  onOpenStep,
}: {
  pinnedState: PinnedReadingChainState;
  activePath: string;
  activeLine?: number | undefined;
  activeService?: string | undefined;
  expandSeq: number;
  collapseSeq: number;
  locateSeq: number;
  onSelectChain: (id: string) => void;
  onUnpinChain: (id: string) => void;
  onClearChains: () => void;
  onOpenStep: (target: ReadingChainOpenTarget) => void;
}) {
  const gt = useGT();
  const activeItem = activePinnedReadingChain(pinnedState);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [lastChainId, setLastChainId] = useState<string | null>(activeItem?.id ?? null);
  const [lastExpandSeq, setLastExpandSeq] = useState(expandSeq);
  const [lastCollapseSeq, setLastCollapseSeq] = useState(collapseSeq);
  const [lastLocateSeq, setLastLocateSeq] = useState(locateSeq);
  const [scrollToStepKey, setScrollToStepKey] = useState<{
    readonly key: string;
    readonly seq: number;
  } | null>(null);
  const [pickedStep, setPickedStep] = useState<{
    readonly chainId: string;
    readonly stepKey: string;
    readonly path: string;
    readonly line: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastScrolledSeq = useRef(-1);

  const activeId = activeItem?.id ?? null;
  if (activeId !== lastChainId) {
    setLastChainId(activeId);
    setCollapsed(new Set());
    setPickedStep(null);
  }
  if (expandSeq !== lastExpandSeq) {
    setLastExpandSeq(expandSeq);
    setCollapsed(new Set());
  }
  if (collapseSeq !== lastCollapseSeq) {
    setLastCollapseSeq(collapseSeq);
    if (activeItem) setCollapsed(collectReadingChainBranchKeys(activeItem.chain));
  }

  const matchedStep = activeItem
    ? findReadingChainStepMatch(activeItem.chain, activePath, activeLine, activeService)
    : null;

  if (locateSeq !== lastLocateSeq) {
    setLastLocateSeq(locateSeq);
    if (matchedStep) {
      const next = new Set(collapsed);
      for (const ancestorKey of matchedStep.ancestorKeys) next.delete(ancestorKey);
      setCollapsed(next);
      setScrollToStepKey((current) => ({
        key: matchedStep.stepKey,
        seq: (current?.seq ?? 0) + 1,
      }));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll located reading-chain step into view on explicit locate requests.
  useLayoutEffect(() => {
    if (!scrollToStepKey || lastScrolledSeq.current === scrollToStepKey.seq) return;
    lastScrolledSeq.current = scrollToStepKey.seq;
    const container = containerRef.current;
    if (!container) return;
    const row = container.querySelector<HTMLElement>(
      `[data-chain-step-key="${CSS.escape(scrollToStepKey.key)}"]`,
    );
    if (!row) return;
    const prefersReducedMotion =
      container.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches ?? false;
    row.scrollIntoView({
      block: "nearest",
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  }, [scrollToStepKey]);

  if (!activeItem) return null;

  const { chain } = activeItem;
  const activeTitle = activeItem.title || gt`Reading chain`;
  const activeIndex = Math.max(
    0,
    pinnedState.items.findIndex((item) => item.id === activeItem.id),
  );
  const highlightedStepKey =
    pickedStep &&
    pickedStep.chainId === activeItem.id &&
    (pickedStep.path === activePath ||
      (activeService !== undefined && pickedStep.path === `${activeService}/${activePath}`)) &&
    (activeLine === undefined || pickedStep.line === activeLine)
      ? pickedStep.stepKey
      : (matchedStep?.stepKey ?? null);

  function toggleBranch(key: string) {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
  }

  function openStep(stepKey: string, step: ReadingChainStep, service?: string) {
    const repo = step.service ?? service;
    setPickedStep({
      chainId: activeItem!.id,
      stepKey,
      path: step.path,
      line: step.line,
    });
    onOpenStep({
      path: step.path,
      line: step.line,
      ...(repo ? { service: repo } : {}),
      kind: chain.kind,
    });
  }

  function renderSteps(
    sliceIndex: number,
    steps: readonly ReadingChainStep[],
    depth: number,
    prefix: readonly number[],
    parentService?: string,
  ): React.ReactNode {
    return steps.map((step, index) => {
      const indices = [...prefix, index];
      const stepKey = readingChainStepKey(sliceIndex, indices);
      const hasChildren = (step.children?.length ?? 0) > 0;
      const isExpanded = !collapsed.has(stepKey);
      const isCurrent = highlightedStepKey === stepKey;
      const service = step.service ?? parentService;
      const fileName = step.path.split("/").at(-1) ?? step.path;
      const tooltip = service
        ? `${service}/${step.path}:${step.line}`
        : `${step.path}:${step.line}`;
      return (
        <div key={stepKey}>
          <div
            className="relative flex items-center"
            style={{ paddingLeft: Math.min(depth * 10 + 2, 38) }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={isExpanded ? gt`Collapse branch` : gt`Expand branch`}
                aria-expanded={isExpanded}
                onClick={() => toggleBranch(stepKey)}
                className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              >
                <ChevronRight
                  className={cn(
                    "size-3 transition-transform duration-150 motion-reduce:transition-none",
                    isExpanded && "rotate-90",
                  )}
                />
              </button>
            ) : (
              <span aria-hidden className="w-2.5 shrink-0" />
            )}
            <SharedTooltipTrigger
              label={tooltip}
              render={
                <button
                  type="button"
                  data-chain-step-key={stepKey}
                  data-chain-step={step.path}
                  data-chain-line={step.line}
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => openStep(stepKey, step, parentService)}
                  className={cn(
                    "relative flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md pr-1 pl-1 text-left transition-colors hover:bg-foreground/5 aria-current:bg-primary/10 aria-current:text-foreground",
                  )}
                >
                  {isCurrent && (
                    <span
                      aria-hidden
                      className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-primary"
                    />
                  )}
                  <SquareFunction className="size-3.5 shrink-0 text-info" />
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs" dir="ltr">
                    {step.symbol}
                  </span>
                  <span className="shrink-0 font-mono text-3xs text-muted-foreground" dir="ltr">
                    {fileName}:{step.line}
                  </span>
                </button>
              }
            />
          </div>
          {hasChildren && (
            <div className="workbench-collapsible" data-open={isExpanded ? "true" : "false"}>
              <div className="min-h-0 overflow-hidden">
                {renderSteps(sliceIndex, step.children!, depth + 1, indices, service)}
              </div>
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <div
      data-workbench-reading-chains
      className="workbench-tab-panel-enter flex min-h-0 flex-1 flex-col bg-muted/25"
    >
      <div className="flex h-[34px] shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
        {pinnedState.items.length > 1 ? (
          <Menu>
            <SharedTooltipTrigger
              label={activeTitle}
              render={
                <MenuTrigger
                  data-reading-chain-switcher
                  aria-label={gt`Switch pinned reading chain`}
                  render={
                    <button
                      type="button"
                      className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-accent"
                    />
                  }
                />
              }
            >
              <ChainKindIcon kind={chain.kind} />
              <span className="min-w-0 flex-1 truncate text-xs font-semibold" dir="auto">
                {activeTitle}
              </span>
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-3xs tabular-nums text-muted-foreground">
                {activeIndex + 1}/{pinnedState.items.length}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </SharedTooltipTrigger>
            <MenuPopup align="start" width="content">
              {pinnedState.items.map((item) => (
                <MenuItem key={item.id} onClick={() => onSelectChain(item.id)}>
                  <ChainKindIcon kind={item.chain.kind} />
                  <span className="max-w-60 truncate pr-2 text-xs font-medium" dir="auto">
                    {item.title || gt`Reading chain`}
                  </span>
                  <span className="ml-auto flex size-4 shrink-0 items-center justify-center">
                    {item.id === activeItem.id && <Check className="size-3.5" />}
                  </span>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onClick={() => onUnpinChain(activeItem.id)}>
                <PinOff className="size-3.5" />
                {gt`Unpin current chain`}
              </MenuItem>
              <MenuItem variant="destructive" onClick={onClearChains}>
                <Trash2 className="size-3.5" />
                {gt`Unpin all chains`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : (
          <SharedTooltipTrigger
            label={activeTitle}
            render={
              <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1">
                <ChainKindIcon kind={chain.kind} />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold" dir="auto">
                  {chain.slices.length === 1
                    ? chain.kind === "feature"
                      ? gt`Feature guide · No diff`
                      : gt`Reading chain`
                    : activeTitle}
                </span>
              </div>
            }
          />
        )}
        <Tool
          icon={PinOff}
          label={gt`Unpin reading chain`}
          onClick={() => onUnpinChain(activeItem.id)}
        />
      </div>

      <div ref={containerRef} className="min-h-0 flex-1 overflow-auto px-1 py-1">
        <div key={activeItem.id} className="workbench-chain-switch-enter flex flex-col gap-1">
          {chain.slices.map((slice, sliceIndex) => {
            const sliceKey = readingChainSliceKey(sliceIndex);
            const sliceOpen = !collapsed.has(sliceKey);
            const firstStep = slice.steps[0];
            return (
              <div key={sliceKey} data-chain-slice={sliceIndex}>
                <div className="flex items-center gap-0.5 rounded-md pr-1 hover:bg-foreground/5">
                  <button
                    type="button"
                    aria-label={sliceOpen ? gt`Collapse slice` : gt`Expand slice`}
                    aria-expanded={sliceOpen}
                    onClick={() => toggleBranch(sliceKey)}
                    className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3 transition-transform duration-150 motion-reduce:transition-none",
                        sliceOpen && "rotate-90",
                      )}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!sliceOpen) toggleBranch(sliceKey);
                      if (firstStep) {
                        openStep(readingChainStepKey(sliceIndex, [0]), firstStep);
                      }
                    }}
                    className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-xs font-medium"
                  >
                    {slice.label && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
                        {slice.label}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {slice.title}
                    </span>
                  </button>
                </div>
                <div className="workbench-collapsible" data-open={sliceOpen ? "true" : "false"}>
                  <div className="min-h-0 overflow-hidden pt-0.5">
                    {renderSteps(sliceIndex, slice.steps, 0, [])}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
