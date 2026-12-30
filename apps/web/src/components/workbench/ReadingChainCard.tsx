import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  readingChainId,
  readingChainTitle,
  type parseReadingChain,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChevronRight, ListTree, Pin, PinOff, Route, SquareFunction } from "lucide-react";
import { useGT } from "gt-react";
import { useRef } from "react";
import { selectThreadPinnedReadingChains, useDiffPanelStore } from "~/diffPanelStore";
import { cn } from "~/lib/utils";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { queueReadingChainPinFlight } from "./readingChainFlight";

type Chain = NonNullable<ReturnType<typeof parseReadingChain>>;
type Step = Chain["slices"][number]["steps"][number];

function previewStepLabels(chain: Chain): string[] {
  const labels: string[] = [];
  const visit = (steps: readonly Step[]) => {
    for (const step of steps) {
      labels.push(`${step.symbol} · ${step.path.split("/").at(-1)}:${step.line}`);
      if (labels.length >= 3) return;
      if (step.children) visit(step.children);
      if (labels.length >= 3) return;
    }
  };
  for (const slice of chain.slices) {
    visit(slice.steps);
    if (labels.length >= 3) return labels;
  }
  return labels;
}

export function ReadingChainCard({
  chain,
  threadRef,
}: {
  chain: Chain;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const cardRef = useRef<HTMLDivElement>(null);
  const feature = chain.kind === "feature";
  const hostRef = rightPanelHostRef(threadRef);
  const chainId = readingChainId(chain);
  const pinnedState = useDiffPanelStore((state) => selectThreadPinnedReadingChains(state, hostRef));
  const isPinned = pinnedState.items.some((item) => item.id === chainId);
  const isActivePinned = isPinned && pinnedState.activeId === chainId;

  function open(step: Step, service?: string) {
    const repo = step.service ?? service;
    useRightPanelStore.getState().openDiff(hostRef, {
      ...(repo ? { service: repo } : {}),
      path: step.path,
      line: step.line,
      mode: feature ? "source" : "review",
      maximize: true,
    });
  }

  function pinToSidebar() {
    const cardEl = cardRef.current;
    const rect = cardEl?.getBoundingClientRect();
    const ownerDocument = cardEl?.ownerDocument;
    const { seq } = useDiffPanelStore.getState().pinReadingChain(hostRef, chain);
    if (rect && ownerDocument) {
      queueReadingChainPinFlight({
        threadKey: scopedThreadKey(hostRef),
        seq,
        title:
          readingChainTitle(chain) || (feature ? gt`Feature guide · No diff` : gt`Reading chain`),
        stepLabels: previewStepLabels(chain),
        sourceRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
        ownerDocument,
      });
    }
    const rightPanelStore = useRightPanelStore.getState();
    const panelState = selectThreadRightPanelState(rightPanelStore.byThreadKey, hostRef);
    if (panelState.surfaces.some((surface) => surface.id === "diff")) {
      if (!panelState.isOpen || panelState.activeSurfaceId !== "diff") {
        rightPanelStore.activateSurface(hostRef, "diff");
      }
      if (!panelState.maximized) {
        rightPanelStore.setMaximized(hostRef, true);
      }
      return;
    }
    const first = chain.slices[0]?.steps[0];
    rightPanelStore.openDiff(hostRef, {
      ...(first?.service ? { service: first.service } : {}),
      ...(first ? { path: first.path, line: first.line } : {}),
      mode: feature ? "source" : "review",
      maximize: true,
      sidebarTab: "chains",
    });
  }

  function unpinFromSidebar() {
    useDiffPanelStore.getState().unpinReadingChain(hostRef, chainId);
  }

  function branch(steps: readonly Step[], depth: number, parent?: string): React.ReactNode {
    return steps.map((step) => (
      <div key={`${step.path}:${step.line}:${step.symbol}`}>
        <SharedTooltipTrigger
          label={step.path + ":" + step.line}
          render={
            <button
              type="button"
              data-chain-step={step.path}
              data-chain-line={step.line}
              onClick={() => open(step, parent)}
              className="flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs hover:bg-accent"
              style={{ paddingLeft: 8 + depth * 13 }}
            >
              <SquareFunction className="size-3.5 shrink-0 text-info" />
              <span className="truncate font-mono" dir="ltr">
                {step.symbol}
              </span>
              <span className="ml-auto truncate text-3xs text-muted-foreground">
                {step.path.split("/").at(-1)}:{step.line}
              </span>
            </button>
          }
        />
        {step.children && branch(step.children, depth + 1, step.service ?? parent)}
      </div>
    ));
  }
  return (
    <div
      ref={cardRef}
      data-reading-chain={chain.kind}
      data-reading-chain-pinned={isPinned ? "true" : undefined}
      className="my-2 rounded-lg border border-border bg-muted/30 px-1.5 pb-2 text-foreground"
    >
      <div className="mb-1 flex h-9 items-center gap-1.5 border-b border-border px-1.5 text-xs font-medium">
        {feature ? (
          <ListTree className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <Route className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate">
          {feature ? gt`Feature guide · No diff` : gt`Reading chain`}
        </span>
        <SharedTooltipTrigger
          label={isPinned ? gt`Unpin reading chain` : gt`Pin to review sidebar`}
          render={
            <button
              type="button"
              data-reading-chain-pin-button
              aria-label={isPinned ? gt`Unpin reading chain` : gt`Pin to review sidebar`}
              aria-pressed={isPinned}
              onClick={isPinned ? unpinFromSidebar : pinToSidebar}
              className={cn(
                "group/pin flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
                isPinned
                  ? isActivePinned
                    ? "bg-primary/12 text-primary hover:bg-primary/18"
                    : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {isPinned ? (
                <>
                  <Pin className="size-3.5 fill-current group-hover/pin:hidden" />
                  <PinOff className="hidden size-3.5 group-hover/pin:block" />
                </>
              ) : (
                <Pin className="size-3.5" />
              )}
            </button>
          }
        />
      </div>
      {chain.slices.map((slice) => (
        <div key={`${slice.title}:${slice.label ?? ""}`}>
          <button
            type="button"
            onClick={() => open(slice.steps[0]!)}
            className="flex min-h-8 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-medium hover:bg-accent"
          >
            {slice.label && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
                {slice.label}
              </span>
            )}
            {slice.title}
            <ChevronRight className="ml-auto size-3 shrink-0 text-muted-foreground" />
          </button>
          {branch(slice.steps, 0)}
        </div>
      ))}
    </div>
  );
}
