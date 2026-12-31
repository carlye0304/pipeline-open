import { useAtomValue } from "@effect/atom-react";
import {
  bwsPickerKey,
  bwsRequestKey,
  bwsCreateInput,
  bwsCreateError,
} from "@t3tools/client-runtime/state/bws";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { bwsClient } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { MenuChevron, MenuOverlay } from "../../ui/MenuButton.tsx";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SecureTextField } from "../../ui/SecureTextField.tsx";
import { RequestField } from "./RequestCards.tsx";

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
  const m = useMessages();
  const theme = useTheme();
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
    return (
      <Text fontSize={13} color={theme.muted}>
        {m(msg("Loading Bitwarden keys…"))}
      </Text>
    );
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
      <View layout={{ gap: 6 }}>
        <Text fontSize={13} color={theme.foreground}>
          {props.reference}
        </Text>
        {props.selectedNote ? (
          <Text fontSize={13} color={theme.muted}>
            {props.selectedNote}
          </Text>
        ) : null}
        <Button
          compact
          label={m(msg("Edit"))}
          disabled={disabled}
          onPress={() => {
            setCreating(false);
            props.onSelect("", "");
          }}
        />
      </View>
    );
  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
        <View layout={{ flex: 1 }}>
          <RequestField
            placeholder={m(msg("Search Bitwarden keys and notes"))}
            defaultValue={query}
            editable={!disabled}
            onChange={(text) => setQuery(text.slice(0, 256))}
          />
        </View>
        {options.length && !disabled ? (
          <View
            layout={{
              minWidth: 48,
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
            }}
          >
            <Text color={theme.foreground} fontSize={15}>
              {String(options.length)}
            </Text>
            <MenuChevron />
            <MenuOverlay
              accessibilityTitle={m(msg("Bitwarden key"))}
              items={options.map((item) => ({
                id: item.reference,
                title: item.key,
                subtitle: item.note,
                group: "",
                on: false,
              }))}
              onSelect={choose}
            />
          </View>
        ) : loading ? (
          <ActivityIndicator layout={{ width: 48, height: 24 }} />
        ) : null}
      </View>
      {!options.length && !loading ? (
        <Text fontSize={13} color={theme.muted}>
          {data?.error ??
            (result._tag === "Failure"
              ? m(msg("Could not load Bitwarden keys."))
              : m(msg("No matching Bitwarden keys.")))}
        </Text>
      ) : null}
      <Button
        label={m(msg("New Bitwarden secret"))}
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
  const theme = useTheme();
  const value = useRef("");
  const [hasValue, setHasValue] = useState(false);
  const [name, setName] = useState(props.initialKey);
  const [note, setNote] = useState("");
  const [project, setProject] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const { environmentId, provider } = props;
  const result = useAtomValue(bwsClient.projects({ environmentId, input: { provider } }));
  const projects = AsyncResult.getOrElse(result, () => null)?.projects ?? [];
  const projectId = projects.length === 1 ? projects[0]!.id : project;
  const disabled = saving || props.disabled;
  const save = async () => {
    if (disabled || pending.current || !projects.some((p) => p.id === projectId)) return;
    const input = bwsCreateInput(provider, projectId, name, value.current, note);
    if (!input) return;
    setSaving(true);
    setError("");
    const controller = new AbortController();
    pending.current = controller;
    const response = await runAtomCommand(
      appAtomRegistry,
      bwsClient.create,
      { environmentId, input },
      { signal: controller.signal, reportFailure: false, reportDefect: false },
    );
    if (controller.signal.aborted) return;
    pending.current = null;
    setSaving(false);
    const outcome =
      response._tag === "Success" ? response.value : { status: "unconfirmed" as const };
    if (outcome.status === "created") {
      value.current = "";
      props.onSaved(outcome.reference, outcome.key);
    } else setError(bwsCreateError(outcome.status, m));
  };
  return (
    <View layout={{ gap: 8 }}>
      <Text fontSize={14} color={theme.foreground}>
        {m(msg("New Bitwarden secret"))}
      </Text>
      {projects.length ? (
        <>
          {projects.length === 1 ? (
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Text fontSize={13} color={theme.muted}>
                {m(msg("Bitwarden project"))}
              </Text>
              <Text fontSize={13} color={theme.foreground}>
                {projects[0]!.name}
              </Text>
            </View>
          ) : (
            <>
              <Text fontSize={13} color={theme.muted}>
                {m(msg("Bitwarden project"))}
              </Text>
              {projects.map((p) => (
                <Button
                  key={p.id}
                  compact
                  label={p.name}
                  icon={p.id === projectId ? "checkmark" : "folder"}
                  disabled={disabled}
                  onPress={() => setProject(p.id)}
                />
              ))}
            </>
          )}
          <RequestField
            placeholder={m(msg("Bitwarden key"))}
            defaultValue={name}
            editable={!disabled}
            onChange={setName}
          />
          <SecureTextField
            placeholder={m(msg("Paste the secret"))}
            editable={!disabled}
            onChangeText={(v) => {
              value.current = v;
              setHasValue(!!v.trim() && v.length <= 4096);
            }}
          />
          <RequestField
            placeholder={m(msg("Note (optional)"))}
            editable={!disabled}
            onChange={setNote}
          />
          {error ? (
            <Text fontSize={13} color={theme.danger}>
              {error}
            </Text>
          ) : null}
          <Button
            tone="primary"
            label={
              saving
                ? m(msg("Saving…"))
                : props.useOnSave
                  ? m(msg("Save and use"))
                  : m(msg("Save to Bitwarden"))
            }
            disabled={
              disabled ||
              !hasValue ||
              !projectId ||
              !name.trim() ||
              name.trim() !== bwsRequestKey(name) ||
              note.length > 500
            }
            onPress={() => void save()}
          />
        </>
      ) : (
        <Text fontSize={13} color={theme.muted}>
          {result.waiting || result._tag === "Initial"
            ? m(msg("Loading…"))
            : bwsCreateError("unavailable", m)}
        </Text>
      )}
      <Button compact label={m(msg("Back"))} disabled={disabled} onPress={props.cancel} />
    </View>
  );
}
