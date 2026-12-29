import { useAtomValue } from "@effect/atom-react";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type ComposerUsageTone,
  resolveComposerUsageLimits,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { composerUsageWindowLabel } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

function toneColor(tone: ComposerUsageTone, fallback: string): string {
  if (tone === "error") return "#fb2c36";
  if (tone === "warning") return "#fe9a00";
  return fallback;
}

/**
 * Compact composer usage gauge beside the attach button: dual-segment when a 5-hour session window
 * accompanies a longer limit, single-segment otherwise, scoped to the active model's quota pool.
 */
export function ComposerUsageIndicator(props: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources?: UsageLimitSourceSnapshots | undefined;
  readonly size: number;
  readonly enabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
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
  const primaryColor = toneColor(summary.primary.tone, theme.foreground);
  const secondaryColor = summary.secondary
    ? toneColor(summary.secondary.tone, theme.foreground)
    : theme.foreground;
  const ringBorder = toneColor(summary.tone, theme.iconSubtle);

  const primaryLabel = composerUsageWindowLabel(summary.primary, summary.poolLabel, m);
  const primaryText = showUsed
    ? m(msg`${{ used: primaryFill }}% used`)
    : m(msg`${{ remaining: summary.primary.remainingPercent }}% left`);
  const secondaryLabel = summary.secondary
    ? composerUsageWindowLabel(summary.secondary, summary.poolLabel, m)
    : null;
  const secondaryText = summary.secondary
    ? showUsed
      ? m(msg`${{ used: secondaryFill }}% used`)
      : m(msg`${{ remaining: summary.secondary.remainingPercent }}% left`)
    : null;
  const accessibilityTitle =
    secondaryLabel && secondaryText
      ? m(
          msg`${{ primaryLabel }}: ${{ primaryValue: primaryText }} · ${{ secondaryLabel }}: ${{ secondaryValue: secondaryText }}`,
        )
      : m(msg`${{ primaryLabel }}: ${{ primaryValue: primaryText }}`);

  return (
    <Pressable
      onPress={props.onPress}
      disabled={!props.enabled}
      accessibilityTitle={
        summary.hasMultiplePools && summary.poolLabel
          ? m(msg`${{ pool: summary.poolLabel }} · ${{ summary: accessibilityTitle }}`)
          : accessibilityTitle
      }
      layout={{
        width: Math.max(32, props.size - 10),
        height: props.size,
        justifyContent: "center",
        alignItems: "center",
      }}
      style={{ opacity: props.enabled ? 1 : 0.45 }}
    >
      <View
        layout={{
          width: 22,
          height: 22,
          justifyContent: "center",
          alignItems: "center",
          borderWidth: 1.5,
          gap: 2.5,
          paddingLeft: 3.5,
          paddingRight: 3.5,
        }}
        style={{
          borderColor: ringBorder,
          cornerRadius: 11,
        }}
      >
        {summary.mode === "dual" && summary.secondary !== null ? (
          <>
            <View
              layout={{ width: 12, height: 2.5, flexDirection: "row", overflow: "hidden" }}
              style={{ background: theme.subtle, cornerRadius: 1.25 }}
            >
              {primaryFill > 0 ? (
                <View
                  layout={{ flex: primaryFill }}
                  style={{ background: primaryColor, cornerRadius: 1.25 }}
                />
              ) : null}
              {primaryFill < 100 ? <View layout={{ flex: 100 - primaryFill }} /> : null}
            </View>
            <View
              layout={{ width: 12, height: 2.5, flexDirection: "row", overflow: "hidden" }}
              style={{ background: theme.subtle, cornerRadius: 1.25 }}
            >
              {secondaryFill > 0 ? (
                <View
                  layout={{ flex: secondaryFill }}
                  style={{ background: secondaryColor, cornerRadius: 1.25 }}
                />
              ) : null}
              {secondaryFill < 100 ? <View layout={{ flex: 100 - secondaryFill }} /> : null}
            </View>
          </>
        ) : (
          <View
            layout={{ width: 12, height: 3.5, flexDirection: "row", overflow: "hidden" }}
            style={{ background: theme.subtle, cornerRadius: 1.75 }}
          >
            {primaryFill > 0 ? (
              <View
                layout={{ flex: primaryFill }}
                style={{ background: primaryColor, cornerRadius: 1.75 }}
              />
            ) : null}
            {primaryFill < 100 ? <View layout={{ flex: 100 - primaryFill }} /> : null}
          </View>
        )}
      </View>
    </Pressable>
  );
}
