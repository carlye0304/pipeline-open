import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { resetCreditFailureText } from "@t3tools/client-runtime/state/usage";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditOutcome,
  ServerProviderResetCredits,
} from "@t3tools/contracts/providerUsageLimits";
import type { ResetCreditChoice } from "@t3tools/shared/usageLimits";
import { resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
} from "../../state/server.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const OUTCOME_TEXT: Record<ProviderConsumeResetCreditOutcome, string> = {
  reset: msg("Reset applied. Your windows have cleared."),
  nothingToReset: msg("Nothing to reset right now."),
  noCredit: msg("No reset credit left."),
  alreadyRedeemed: msg("That credit was already redeemed."),
};

function PillButton(props: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{
        minHeight: 36,
        justifyContent: "center",
        paddingLeft: 14,
        paddingRight: 14,
      }}
      style={{ background: theme.subtle, cornerRadius: 18, opacity: props.disabled ? 0.45 : 1 }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** apps/mobile confirms in an alert; Nitro has none, so the confirmation opens in place. */
export function ResetCredits(props: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderConsumeResetCreditInput;
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canManage = useAtomValue(
    environmentSession.sessionStateAtom(props.environmentId),
    (result) => sessionHasScope(result, AuthProvidersManageScope),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const redeem = async (choice: ResetCreditChoice) => {
    if (!readEnvironmentScope(props.environmentId, AuthProvidersManageScope)) return;
    setConfirming(null);
    setBusyKey(choice.key);
    setStatus(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.consumeResetCredit,
      { environmentId: props.environmentId, input: choice.input },
      { reportFailure: false },
    );
    setBusyKey(null);
    setStatus(
      result._tag === "Success"
        ? (result.value.warning ?? mNow(OUTCOME_TEXT[result.value.outcome]))
        : resetCreditFailureText(result, mNow),
    );
  };

  return (
    <View layout={{ gap: 8 }}>
      {resetCreditChoices(props.credits, props.input, props.now, false, m).map((choice) => (
        <View key={choice.key} layout={{ gap: 8 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <Text fontSize={12} color={theme.tertiary} numberOfLines={0} layout={{ flexShrink: 1 }}>
              {choice.summary}
            </Text>
            {choice.availableCount > 0 && confirming !== choice.key ? (
              <PillButton
                label={
                  busyKey === choice.key
                    ? m(msg({ context: "reset credit is being used" })`Using…`)
                    : choice.actionLabel
                }
                disabled={busyKey !== null || !canManage}
                onPress={() => setConfirming(choice.key)}
              />
            ) : null}
          </View>
          {confirming === choice.key ? (
            <View layout={{ gap: 8 }}>
              <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                {m(msg("Use a reset credit?"))}
              </Text>
              <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                {choice.confirmDescription}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <PillButton label={m(msg("Cancel"))} onPress={() => setConfirming(null)} />
                <PillButton label={m(msg("Use credit"))} onPress={() => void redeem(choice)} />
              </View>
            </View>
          ) : null}
        </View>
      ))}
      {canManage ? null : (
        <Text fontSize={12} color={theme.tertiary}>
          {m(msg("This connection cannot manage provider accounts."))}
        </Text>
      )}
      {status === null ? null : (
        <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
          {status}
        </Text>
      )}
    </View>
  );
}
