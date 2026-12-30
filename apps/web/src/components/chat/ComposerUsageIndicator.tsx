import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import {
  COMPOSER_USAGE_RING_GEOMETRY,
  type ComposerUsageLimitsSummary,
  type ComposerUsageTone,
  type ComposerUsageWindowItem,
  resolveComposerUsageLimits,
  usageLimitDisplayPercent,
  usageRingArcStroke,
} from "@t3tools/shared/usageLimits";
import {
  composerUsageSourceLabel,
  composerUsageWindowLabel,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ResetCreditDialog, useResetCredit } from "../usage/UsageLimits";
import { composerFloatingLayerProps } from "./composerEventScope";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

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
  const { radius, strokeWidth, dualTopArc, dualBottomArc, singleRingRemaining, singleRingUsed } =
    COMPOSER_USAGE_RING_GEOMETRY;

  if (summary.mode === "dual" && summary.secondary !== null) {
    const primaryStroke = usageRingArcStroke(primaryFill, "arc");
    const secondaryStroke = usageRingArcStroke(secondaryFill, "arc");
    return (
      <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" aria-hidden="true">
        <path
          d={dualTopArc}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          className={
            summary.primary.tone === "error" && primaryFill === 0
              ? "text-destructive/45"
              : "opacity-25"
          }
        />
        {primaryStroke !== null ? (
          <path
            d={dualTopArc}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${primaryStroke.dashLength} ${primaryStroke.gapLength}`}
            strokeDashoffset={primaryStroke.dashOffset || undefined}
            className={segmentToneClass(summary.primary.tone)}
          />
        ) : null}
        <path
          d={dualBottomArc}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          className={
            summary.secondary.tone === "error" && secondaryFill === 0
              ? "text-destructive/45"
              : "opacity-25"
          }
        />
        {secondaryStroke !== null ? (
          <path
            d={dualBottomArc}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${secondaryStroke.dashLength} ${secondaryStroke.gapLength}`}
            strokeDashoffset={secondaryStroke.dashOffset || undefined}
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

  const singleStroke = usageRingArcStroke(primaryFill, "ring");
  return (
    <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r={radius}
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className={
          summary.primary.tone === "error" && primaryFill === 0
            ? "text-destructive/45"
            : "opacity-25"
        }
      />
      {singleStroke !== null ? (
        <path
          d={showUsed ? singleRingUsed : singleRingRemaining}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${singleStroke.dashLength} ${singleStroke.gapLength}`}
          strokeDashoffset={singleStroke.dashOffset || undefined}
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
