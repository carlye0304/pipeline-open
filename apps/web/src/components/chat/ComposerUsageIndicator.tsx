import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import {
  type ComposerUsageLimitsSummary,
  type ComposerUsageTone,
  type ComposerUsageWindowItem,
  resolveComposerUsageLimits,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import {
  composerUsageSourceLabel,
  composerUsageWindowLabel,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { memo, useState } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ResetCreditDialog, useResetCredit } from "../usage/UsageLimits";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { composerFloatingLayerProps } from "./composerEventScope";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

// Top and bottom 136-degree arcs centered at (10, 10) with r = 7.2, both anchored on the left
// so remaining quota shrinks right-to-left (and the faded used segment grows right-to-left).
const DUAL_TOP_ARC = "M 3.324 7.303 A 7.2 7.2 0 0 1 16.676 7.303";
const DUAL_BOTTOM_ARC = "M 3.324 12.697 A 7.2 7.2 0 0 0 16.676 12.697";
// Single-ring paths starting at 12 o'clock (10, 2.8): counter-clockwise for remaining% so the
// faded used arc starts at 12 o'clock and grows clockwise down the right side; clockwise for used%.
const SINGLE_RING_REMAINING = "M 10 2.8 A 7.2 7.2 0 1 0 10 17.2 A 7.2 7.2 0 1 0 10 2.8";
const SINGLE_RING_USED = "M 10 2.8 A 7.2 7.2 0 1 1 10 17.2 A 7.2 7.2 0 1 1 10 2.8";

function segmentToneClass(tone: ComposerUsageTone): string {
  if (tone === "error") return "text-destructive";
  if (tone === "warning") return "text-warning";
  return "text-current";
}

function segmentBarClass(tone: ComposerUsageTone): string {
  if (tone === "error") return "bg-destructive";
  if (tone === "warning") return "bg-warning";
  return "bg-foreground/75";
}

function segmentValueClass(tone: ComposerUsageTone): string {
  if (tone === "error") return "text-destructive";
  if (tone === "warning") return "text-warning-foreground";
  return "text-foreground";
}

function UsageRingGlyph({
  summary,
  showUsed,
}: {
  readonly summary: ComposerUsageLimitsSummary;
  readonly showUsed: boolean;
}) {
  const primaryFill = usageLimitDisplayPercent(summary.primary.remainingPercent, showUsed);
  const secondaryFill = summary.secondary
    ? usageLimitDisplayPercent(summary.secondary.remainingPercent, showUsed)
    : 0;

  if (summary.mode === "dual" && summary.secondary !== null) {
    return (
      <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" aria-hidden="true">
        <path
          d={DUAL_TOP_ARC}
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          className={
            summary.primary.tone === "error" && primaryFill === 0
              ? "text-destructive/45"
              : "opacity-25"
          }
        />
        {primaryFill > 0 ? (
          <path
            d={DUAL_TOP_ARC}
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${Math.max(2, primaryFill)} 101`}
            className={segmentToneClass(summary.primary.tone)}
          />
        ) : null}
        <path
          d={DUAL_BOTTOM_ARC}
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          className={
            summary.secondary.tone === "error" && secondaryFill === 0
              ? "text-destructive/45"
              : "opacity-25"
          }
        />
        {secondaryFill > 0 ? (
          <path
            d={DUAL_BOTTOM_ARC}
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${Math.max(2, secondaryFill)} 101`}
            className={segmentToneClass(summary.secondary.tone)}
          />
        ) : null}
        <rect
          x="8.45"
          y="8.45"
          width="3.1"
          height="3.1"
          rx="0.6"
          transform="rotate(45 10 10)"
          fill="currentColor"
          className={cn(
            summary.tone === "error"
              ? "text-destructive"
              : summary.tone === "warning"
                ? "text-warning"
                : "opacity-55",
          )}
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r="7.2"
        stroke="currentColor"
        strokeWidth="1.85"
        className={
          summary.primary.tone === "error" && primaryFill === 0
            ? "text-destructive/45"
            : "opacity-25"
        }
      />
      {primaryFill > 0 ? (
        <path
          d={showUsed ? SINGLE_RING_USED : SINGLE_RING_REMAINING}
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${Math.max(2, primaryFill)} 101`}
          className={segmentToneClass(summary.primary.tone)}
        />
      ) : null}
      <rect
        x="8.45"
        y="8.45"
        width="3.1"
        height="3.1"
        rx="0.6"
        transform="rotate(45 10 10)"
        fill="currentColor"
        className={cn(
          summary.tone === "error"
            ? "text-destructive"
            : summary.tone === "warning"
              ? "text-warning"
              : "opacity-55",
        )}
      />
    </svg>
  );
}

function WindowLimitRow({
  window,
  poolLabel,
  showUsed,
  now,
}: {
  readonly window: ComposerUsageWindowItem;
  readonly poolLabel: string | null;
  readonly showUsed: boolean;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const label = composerUsageWindowLabel(window, poolLabel, m);
  const displayed = usageLimitDisplayPercent(window.remainingPercent, showUsed);
  const resetsIn = formatResetsIn(window, now, m, "refill");
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="truncate font-medium text-foreground">{label}</span>
        <span className={cn("shrink-0 font-medium tabular-nums", segmentValueClass(window.tone))}>
          {showUsed
            ? gt`${{ used: displayed }}% used`
            : gt`${{ remaining: window.remainingPercent }}% left`}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
          {displayed > 0 ? (
            <div
              className={cn("h-full rounded-full", segmentBarClass(window.tone))}
              style={{ width: `${displayed}%` }}
            />
          ) : null}
        </div>
        {resetsIn ? (
          resetsAt ? (
            <SharedTooltipTrigger
              label={resetsAt}
              render={<span className="shrink-0 text-2xs text-muted-foreground tabular-nums" />}
            >
              {resetsIn}
            </SharedTooltipTrigger>
          ) : (
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{resetsIn}</span>
          )
        ) : null}
      </div>
    </div>
  );
}

export const ComposerUsageIndicator = memo(function ComposerUsageIndicator({
  environmentId,
  providerInstanceId,
  model,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const resetCredit = useResetCredit(environmentId);

  const providers = resolveProvidersForCwd(config?.providers ?? EMPTY_SERVER_PROVIDERS, cwd);
  const summary = resolveComposerUsageLimits({
    providerInstanceId,
    model,
    providers,
    sources: config?.usageLimitSources ?? EMPTY_SOURCES,
    now,
  });

  if (summary === null) return null;

  const primaryLabel = composerUsageWindowLabel(summary.primary, summary.poolLabel, m);
  const primaryValue = showUsed
    ? gt`${{ used: usageLimitDisplayPercent(summary.primary.remainingPercent, true) }}% used`
    : gt`${{ remaining: summary.primary.remainingPercent }}% left`;
  const secondaryLabel = summary.secondary
    ? composerUsageWindowLabel(summary.secondary, summary.poolLabel, m)
    : null;
  const secondaryValue = summary.secondary
    ? showUsed
      ? gt`${{ used: usageLimitDisplayPercent(summary.secondary.remainingPercent, true) }}% used`
      : gt`${{ remaining: summary.secondary.remainingPercent }}% left`
    : null;

  const tooltipSummary =
    secondaryLabel && secondaryValue
      ? gt`${{ primaryLabel }}: ${{ primaryValue }} · ${{ secondaryLabel }}: ${{ secondaryValue }}`
      : gt`${{ primaryLabel }}: ${{ primaryValue }}`;

  const sourceHeader = composerUsageSourceLabel(summary, m);
  const resetChoices =
    summary.resetCreditInput && summary.resetCredits && summary.resetCredits.availableCount > 0
      ? resetCreditChoices(summary.resetCredits, summary.resetCreditInput, now, true, m)
      : [];

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await settlePromise(() =>
      refreshUsageLimits(
        environmentId,
        () =>
          refreshProviders({
            environmentId,
            input: { limitsOnly: true, fresh: true },
          }),
        false,
      ),
    );
    setRefreshing(false);
  };

  const handleOpenUsagePage = () => {
    saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
    setOpen(false);
    void navigate({ to: "/usage" });
  };

  const handleOpenExternalUsage = (url: string) => {
    setOpen(false);
    void ensureLocalApi().shell.openExternal(url);
  };

  const formatCredits = (credits: NonNullable<ComposerUsageLimitsSummary["credits"]>): string => {
    if (credits.unlimited) return gt`Unlimited`;
    const balance = credits.balance?.trim() ?? "";
    if (!balance) return gt`Available`;
    if (/credits?$/i.test(balance)) return balance;
    return gt`${{ balance }} credits`;
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          disabled={open}
          label={
            <div className="flex flex-col gap-0.5">
              {summary.hasMultiplePools && summary.poolLabel ? (
                <span className="font-medium text-foreground">{summary.poolLabel}</span>
              ) : null}
              <span>{tooltipSummary}</span>
            </div>
          }
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-composer-usage-trigger="true"
                  data-usage-ring-mode={summary.mode}
                  data-usage-pool={summary.poolId ?? ""}
                  onPointerDown={(event) => event.preventDefault()}
                  aria-label={
                    summary.hasMultiplePools && summary.poolLabel
                      ? gt`${{ pool: summary.poolLabel }} · ${{ summary: tooltipSummary }}`
                      : tooltipSummary
                  }
                />
              }
            />
          }
        >
          <UsageRingGlyph summary={summary} showUsed={showUsed} />
        </SharedTooltipTrigger>

        <PopoverPopup
          side="top"
          align="start"
          sideOffset={8}
          padding="none"
          width="sm"
          initialFocus={(openType) => openType === "keyboard"}
          {...composerFloatingLayerProps}
        >
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-xs text-muted-foreground">{sourceHeader}</span>
                {summary.hasMultiplePools && summary.poolLabel ? (
                  <span className="truncate text-xs font-medium text-foreground">
                    {summary.poolLabel}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={refreshing}
                onClick={() => void handleRefresh()}
                aria-label={gt`Refresh usage limits`}
              >
                <RefreshIcon size="xs" refreshing={refreshing} />
              </Button>
            </div>

            <div className="flex flex-col gap-2.5 border-t border-border/60 px-3.5 py-2.5">
              {summary.windows.map((window) => (
                <WindowLimitRow
                  key={`${window.kind}:${window.id}`}
                  window={window}
                  poolLabel={summary.poolLabel}
                  showUsed={showUsed}
                  now={now}
                />
              ))}

              {summary.credits ? (
                <div className="flex items-baseline justify-between gap-3 pt-0.5 text-xs">
                  <span className="text-muted-foreground">
                    <T>Credits</T>
                  </span>
                  <span className="font-medium text-foreground tabular-nums">
                    {formatCredits(summary.credits)}
                  </span>
                </div>
              ) : null}

              {summary.extraWindows.map((extra) => {
                const extraDisplayed = usageLimitDisplayPercent(extra.remainingPercent, showUsed);
                return (
                  <div
                    key={`${extra.kind}:${extra.id}`}
                    className="flex items-baseline justify-between gap-3 pt-0.5 text-xs"
                  >
                    <span className="truncate text-muted-foreground">
                      {composerUsageWindowLabel(extra, summary.poolLabel, m)}
                    </span>
                    <span className="shrink-0 font-medium text-foreground tabular-nums">
                      {showUsed
                        ? gt`${{ used: extraDisplayed }}% used`
                        : gt`${{ remaining: extra.remainingPercent }}% left`}
                    </span>
                  </div>
                );
              })}

              {resetChoices.length > 0 || resetCredit.status !== null ? (
                <div className="flex flex-col gap-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                  {resetChoices.map((choice) => (
                    <div key={choice.key} className="flex items-center justify-between gap-2">
                      <span className="truncate tabular-nums">{choice.summary}</span>
                      {choice.availableCount > 0 ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={resetCredit.busyKey !== null || !resetCredit.canManageProviders}
                          onClick={() => {
                            setOpen(false);
                            resetCredit.confirm(choice);
                          }}
                        >
                          {resetCredit.busyKey === choice.key ? gt`Using…` : choice.actionLabel}
                        </Button>
                      ) : null}
                    </div>
                  ))}
                  {resetCredit.status ? (
                    <span className="text-foreground">{resetCredit.status}</span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-1 border-t border-border/60 px-2 py-1.5">
              {summary.externalUsage ? (
                <>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => handleOpenExternalUsage(summary.externalUsage!.url)}
                  >
                    <span className="truncate">
                      <T>Manage usage</T>
                    </span>
                    <ExternalLinkIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  </button>
                  <button
                    type="button"
                    className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={handleOpenUsagePage}
                  >
                    <T>All usage</T>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={handleOpenUsagePage}
                >
                  <T>Manage usage</T>
                </button>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      <ResetCreditDialog
        open={resetCredit.confirming}
        onOpenChange={resetCredit.setConfirming}
        choice={resetCredit.choice}
        onConfirm={() => void resetCredit.redeem()}
        disabled={!resetCredit.canManageProviders}
      />
    </>
  );
});
