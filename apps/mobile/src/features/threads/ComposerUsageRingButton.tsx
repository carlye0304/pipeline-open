import { useAtomValue } from "@effect/atom-react";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  COMPOSER_USAGE_RING_GEOMETRY,
  type ComposerUsageTone,
  resolveComposerUsageLimits,
  usageLimitDisplayPercent,
  usageRingArcStroke,
} from "@t3tools/shared/usageLimits";
import { composerUsageWindowLabel } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, StyleSheet } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { useNowMinuteMs } from "../../lib/clock";
import { usageLimitsShowUsedAtom } from "../../state/preferences";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

const colorOf = (style: ReturnType<typeof useResolveClassNames>, fallback: string) =>
  String((StyleSheet.flatten(style) as Record<string, unknown>).color ?? fallback);

function toneColor(
  tone: ComposerUsageTone,
  palette: { readonly normal: string; readonly warning: string; readonly error: string },
): string {
  if (tone === "error") return palette.error;
  if (tone === "warning") return palette.warning;
  return palette.normal;
}

export function ComposerUsageRingButton(props: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources?: UsageLimitSourceSnapshots | undefined;
  readonly size?: "regular" | "large";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const palette = {
    normal: colorOf(useResolveClassNames("text-icon"), "#71717b"),
    warning: colorOf(useResolveClassNames("text-warning-foreground"), "#fe9a00"),
    error: colorOf(useResolveClassNames("text-danger-foreground"), "#fb2c36"),
  };
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const now = useNowMinuteMs();

  const summary = resolveComposerUsageLimits({
    providerInstanceId: props.providerInstanceId,
    model: props.model,
    providers: props.providers,
    sources: props.sources ?? EMPTY_SOURCES,
    now,
  });
  if (summary === null) return null;

  const primaryFill = usageLimitDisplayPercent(summary.primary.remainingPercent, showUsed);
  const secondaryFill = summary.secondary
    ? usageLimitDisplayPercent(summary.secondary.remainingPercent, showUsed)
    : 0;
  const iconSize = props.size === "large" ? 22 : 20;
  const normalStroke = palette.normal;
  const primaryColor = toneColor(summary.primary.tone, palette);
  const secondaryColor = summary.secondary
    ? toneColor(summary.secondary.tone, palette)
    : normalStroke;
  const centerColor = toneColor(summary.tone, palette);

  const primaryLabel = composerUsageWindowLabel(summary.primary, summary.poolLabel, m);
  const primaryText = showUsed
    ? gt`${{ used: primaryFill }}% used`
    : gt`${{ remaining: summary.primary.remainingPercent }}% left`;
  const secondaryLabel = summary.secondary
    ? composerUsageWindowLabel(summary.secondary, summary.poolLabel, m)
    : null;
  const secondaryText = summary.secondary
    ? showUsed
      ? gt`${{ used: secondaryFill }}% used`
      : gt`${{ remaining: summary.secondary.remainingPercent }}% left`
    : null;
  const label =
    secondaryLabel && secondaryText
      ? gt`${{ primaryLabel }}: ${{ primaryValue: primaryText }} · ${{ secondaryLabel }}: ${{ secondaryValue: secondaryText }}`
      : gt`${{ primaryLabel }}: ${{ primaryValue: primaryText }}`;

  const { radius, strokeWidth, dualTopArc, dualBottomArc, singleRingRemaining, singleRingUsed } =
    COMPOSER_USAGE_RING_GEOMETRY;
  const primaryArcStroke = usageRingArcStroke(primaryFill, "arc");
  const secondaryArcStroke = usageRingArcStroke(secondaryFill, "arc");
  const singleCircleStroke = usageRingArcStroke(primaryFill, "ring");

  return (
    <Pressable
      accessibilityLabel={
        summary.hasMultiplePools && summary.poolLabel
          ? gt`${{ pool: summary.poolLabel }} · ${{ summary: label }}`
          : label
      }
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="h-[44px] w-[34px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
    >
      <Svg key={summary.mode} width={iconSize} height={iconSize} viewBox="0 0 20 20" fill="none">
        {summary.mode === "dual" && summary.secondary !== null ? (
          <>
            <Path
              d={dualTopArc}
              stroke={
                summary.primary.tone === "error" && primaryFill === 0 ? palette.error : normalStroke
              }
              strokeOpacity={summary.primary.tone === "error" && primaryFill === 0 ? 0.45 : 0.25}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
            {primaryArcStroke !== null ? (
              <Path
                d={dualTopArc}
                stroke={primaryColor}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={`${primaryArcStroke.dashLength} ${primaryArcStroke.gapLength}`}
                strokeDashoffset={primaryArcStroke.dashOffset || undefined}
              />
            ) : null}
            <Path
              d={dualBottomArc}
              stroke={
                summary.secondary.tone === "error" && secondaryFill === 0
                  ? palette.error
                  : normalStroke
              }
              strokeOpacity={
                summary.secondary.tone === "error" && secondaryFill === 0 ? 0.45 : 0.25
              }
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
            {secondaryArcStroke !== null ? (
              <Path
                d={dualBottomArc}
                stroke={secondaryColor}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={`${secondaryArcStroke.dashLength} ${secondaryArcStroke.gapLength}`}
                strokeDashoffset={secondaryArcStroke.dashOffset || undefined}
              />
            ) : null}
          </>
        ) : (
          <>
            <Circle
              cx={10}
              cy={10}
              r={radius}
              stroke={
                summary.primary.tone === "error" && primaryFill === 0 ? palette.error : normalStroke
              }
              strokeOpacity={summary.primary.tone === "error" && primaryFill === 0 ? 0.45 : 0.25}
              strokeWidth={strokeWidth}
            />
            {singleCircleStroke !== null ? (
              <Path
                key={showUsed ? "used" : "remaining"}
                d={showUsed ? singleRingUsed : singleRingRemaining}
                stroke={primaryColor}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={`${singleCircleStroke.dashLength} ${singleCircleStroke.gapLength}`}
                strokeDashoffset={singleCircleStroke.dashOffset || undefined}
              />
            ) : null}
          </>
        )}
        <Rect
          x={8.45}
          y={8.45}
          width={3.1}
          height={3.1}
          rx={0.6}
          fill={centerColor}
          fillOpacity={summary.tone === "normal" ? 0.55 : 1}
          rotation={45}
          origin="10, 10"
        />
      </Svg>
    </Pressable>
  );
}
