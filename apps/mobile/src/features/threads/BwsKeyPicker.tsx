import { useAtomValue } from "@effect/atom-react";
import {
  bwsPickerKey,
  bwsRequestKey,
  bwsCreateInput,
  bwsCreateError,
} from "@t3tools/client-runtime/state/bws";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { Button } from "../../components/ui/Button";
import { bwsClient } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function BwsKeyPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: SecretProviderId;
  readonly reference: string;
  readonly suggestion: string;
  readonly disabled: boolean;
  readonly matching?: boolean;
  readonly selectedNote?: string | undefined;
  readonly onCreated?: (reference: string) => void;
  readonly onSelect: (reference: string, key: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<boolean>();
  const key = bwsPickerKey(query, props.suggestion);
  const { environmentId, provider } = props;
  const showCreate =
    creating ?? Boolean(props.onCreated && !props.reference && bwsRequestKey(props.suggestion));
  const result = useAtomValue(
    bwsClient.keys({
      environmentId,
      input: { provider, q: (bwsPickerKey(query) ?? query).trim() },
      disabled: !!(props.matching || showCreate || props.reference),
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const loading = result.waiting || result._tag === "Initial";
  const disabled = props.disabled;
  const options = data?.keys ?? [];
  const choose = (reference: string) => {
    const item = options.find((candidate) => candidate.reference === reference);
    if (!item || disabled) return;
    setQuery("");
    props.onSelect(item.reference, item.key);
  };
  if (props.matching)
    return <Text className="text-sm text-foreground-muted">{gt`Loading Bitwarden keys…`}</Text>;
  if (showCreate)
    return (
      <CreateBwsSecret
        environmentId={environmentId}
        provider={provider}
        initialKey={key ?? ""}
        disabled={disabled}
        useOnSave={!!props.onCreated}
        cancel={() => setCreating(false)}
        onSaved={(reference, name) => {
          setCreating(false);
          setQuery("");
          props.onSelect(reference, name);
          props.onCreated?.(reference);
        }}
      />
    );
  if (props.reference)
    return (
      <View className="gap-1">
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 font-t3-mono text-sm" numberOfLines={1}>
            {props.reference}
          </Text>
          <Button
            label={gt`Edit`}
            disabled={disabled}
            onPress={() => {
              setCreating(false);
              props.onSelect("", "");
            }}
          />
        </View>
        {props.selectedNote ? (
          <Text className="text-sm text-foreground-muted">{props.selectedNote}</Text>
        ) : null}
      </View>
    );
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-2">
        <TextInput
          className="flex-1"
          accessibilityLabel={gt`Search Bitwarden keys and notes`}
          placeholder={gt`Search Bitwarden keys and notes`}
          value={query}
          onChangeText={setQuery}
          editable={!disabled}
          maxLength={256}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
        />
        {options.length && !disabled ? (
          <Menu
            accessible
            accessibilityLabel={gt`Bitwarden key`}
            accessibilityRole="button"
            style={{ minWidth: 48, minHeight: 48 }}
            actions={options.map((item) => ({
              id: item.reference,
              title: item.key,
              subtitle: item.note,
            }))}
            onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
          >
            <View className="min-h-12 flex-row items-center justify-center gap-1.5 rounded-lg bg-secondary px-2">
              <Text className="text-sm font-t3-medium text-foreground">{options.length}</Text>
              <SymbolView
                name={{ ios: "chevron.up.chevron.down", android: "keyboard_arrow_down" }}
                size={14}
                tintColorClassName="accent-icon"
              />
            </View>
          </Menu>
        ) : loading ? (
          <View className="w-[48px]">
            <AppActivityIndicator accessibilityLabel={gt`Loading Bitwarden keys…`} />
          </View>
        ) : null}
      </View>
      {!options.length && !loading ? (
        <Text className="text-sm text-foreground-muted">
          {data?.error ??
            (result._tag === "Failure"
              ? gt`Could not load Bitwarden keys.`
              : gt`No matching Bitwarden keys.`)}
        </Text>
      ) : null}
      <Button
        label={gt`New Bitwarden secret`}
        disabled={disabled}
        onPress={() => setCreating(true)}
      />
    </View>
  );
}

function CreateBwsSecret(props: {
  environmentId: EnvironmentId;
  provider: SecretProviderId;
  initialKey: string;
  disabled: boolean;
  cancel: () => void;
  useOnSave: boolean;
  onSaved: (reference: string, key: string) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const [value, setValue] = useState("");
  const create = useAtomCommand(bwsClient.create, { reportFailure: false, reportDefect: false });
  const [name, setName] = useState(props.initialKey);
  const [note, setNote] = useState("");
  const [project, setProject] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- never answer a dismissed card after a vault write
  useEffect(() => () => pending.current?.abort(), []);
  const { environmentId, provider } = props;
  const result = useAtomValue(bwsClient.projects({ environmentId, input: { provider } }));
  const projects = AsyncResult.getOrElse(result, () => null)?.projects ?? [];
  const projectId = projects.length === 1 ? projects[0]!.id : project;
  const disabled = saving || props.disabled;
  const save = async () => {
    if (disabled || pending.current || !projects.some((p) => p.id === projectId)) return;
    const input = bwsCreateInput(provider, projectId, name, value, note);
    if (!input) return;
    setSaving(true);
    setError("");
    const controller = new AbortController();
    pending.current = controller;
    const response = await create({ environmentId, input }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    pending.current = null;
    setSaving(false);
    const outcome =
      response._tag === "Success" ? response.value : { status: "unconfirmed" as const };
    if (outcome.status === "created") {
      setValue("");
      props.onSaved(outcome.reference, outcome.key);
    } else setError(bwsCreateError(outcome.status, m));
  };
  return (
    <View className="gap-2">
      <Text className="font-t3-medium text-sm">{gt`New Bitwarden secret`}</Text>
      {projects.length ? (
        <>
          {projects.length === 1 ? (
            <View className="flex-row items-center gap-2">
              <Text className="text-sm text-foreground-muted">{gt`Bitwarden project`}</Text>
              <Text className="min-w-0 flex-1 text-sm">{projects[0]!.name}</Text>
            </View>
          ) : (
            <>
              <Text className="text-sm text-foreground-muted">{gt`Bitwarden project`}</Text>
              {projects.map((p) => (
                <Button
                  key={p.id}
                  label={p.name}
                  tone={p.id === projectId ? "primary" : "secondary"}
                  disabled={disabled}
                  onPress={() => setProject(p.id)}
                />
              ))}
            </>
          )}
          <TextInput
            accessibilityLabel={gt`Bitwarden key`}
            placeholder={gt`Bitwarden key`}
            autoCapitalize="none"
            autoCorrect={false}
            value={name}
            editable={!disabled}
            maxLength={128}
            onChangeText={setName}
          />
          <SecretTextInput
            accessibilityLabel={gt`Paste the secret`}
            placeholder={gt`Paste the secret`}
            value={value}
            editable={!disabled}
            onChangeText={setValue}
            saving={saving}
            onSubmitEditing={setValue}
          />
          <TextInput
            accessibilityLabel={gt`Note (optional)`}
            placeholder={gt`Note (optional)`}
            value={note}
            editable={!disabled}
            maxLength={500}
            onChangeText={setNote}
          />
          {error ? (
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {error}
            </Text>
          ) : null}
          <Button
            tone="primary"
            label={
              saving ? gt`Saving…` : props.useOnSave ? gt`Save and use` : gt`Save to Bitwarden`
            }
            disabled={disabled || !bwsCreateInput(provider, projectId, name, value, note)}
            onPress={() => void save()}
          />
        </>
      ) : (
        <Text className="text-sm text-foreground-muted">
          {result.waiting || result._tag === "Initial"
            ? gt`Loading…`
            : bwsCreateError("unavailable", m)}
        </Text>
      )}
      <Button label={gt`Back`} disabled={disabled} onPress={props.cancel} />
    </View>
  );
}
