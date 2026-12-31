import { useAtomValue } from "@effect/atom-react";
import {
  bwsRequestKey,
  bwsPickerKey,
  bwsCreateInput,
  bwsCreateError,
} from "@t3tools/client-runtime/state/bws";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, KeyRoundIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { bwsClient } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxInput,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "../ui/combobox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface PickerProps {
  readonly id?: string;
  readonly autoFocus?: boolean;
  readonly leadingAddon?: ReactNode;
  readonly onClear?: () => void;
  readonly label: string;
  readonly environmentId: EnvironmentId;
  readonly provider: SecretProviderId;
  readonly reference: string;
  readonly suggestion?: string;
  readonly disabled?: boolean | undefined;
  readonly selectedNote?: string | undefined;
  readonly onCreated?: (reference: string) => void;
  readonly onSelect: (reference: string, key: string) => void;
}

export function BwsKeyPicker(props: PickerProps) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(() =>
    Boolean(props.onCreated && !props.reference && bwsRequestKey(props.suggestion ?? "")),
  );
  const choose = (reference: string, name: string) => {
    setEditing(false);
    setQuery("");
    props.onSelect(reference, name);
  };
  if (creating)
    return (
      <CreateBwsSecret
        {...props}
        initialKey={bwsPickerKey(query, props.suggestion) ?? ""}
        cancel={() => setCreating(false)}
        onSelect={(reference, name) => {
          setCreating(false);
          choose(reference, name);
          props.onCreated?.(reference);
        }}
      />
    );
  const selected = props.reference && !editing;
  return (
    <div className="grid min-w-0 flex-1 gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {props.leadingAddon}
        {selected ? (
          <Button
            type="button"
            variant="outline"
            id={props.id}
            aria-label={gt`Change ${{ label: props.label }}`}
            disabled={props.disabled}
            className="min-w-0 flex-1"
            onClick={() => {
              setEditing(true);
              props.onClear?.();
            }}
          >
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
            <code className="min-w-0 flex-1 truncate text-start" dir="ltr">
              {props.reference}
            </code>
            <span className="text-xs text-muted-foreground">
              <T>Change</T>
            </span>
          </Button>
        ) : (
          <>
            <BwsSearch
              {...props}
              query={query}
              onQuery={setQuery}
              onSelect={choose}
              autoFocus={editing || !!props.autoFocus}
            />
            <Button
              type="button"
              variant="outline"
              aria-label={gt`New Bitwarden secret`}
              disabled={props.disabled}
              onClick={() => setCreating(true)}
            >
              <PlusIcon aria-hidden />
              <T>Create</T>
            </Button>
          </>
        )}
      </div>
      {selected && props.selectedNote ? (
        <p className="px-1 text-xs wrap-anywhere text-muted-foreground">{props.selectedNote}</p>
      ) : null}
    </div>
  );
}

function BwsSearch(props: PickerProps & { query: string; onQuery: (next: string) => void }) {
  const gt = useGT();
  const result = useAtomValue(
    bwsClient.keys({
      environmentId: props.environmentId,
      input: { provider: props.provider, q: (bwsPickerKey(props.query) ?? props.query).trim() },
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const loading = result.waiting || result._tag === "Initial";
  const options = data?.keys ?? [];
  return (
    <div className="min-w-0 flex-1">
      <Combobox<(typeof options)[number]>
        items={options}
        itemToStringLabel={(item) => item.key}
        itemToStringValue={(item) => item.reference}
        filter={null}
        value={null}
        inputValue={props.query}
        onInputValueChange={(value, details) => {
          if (details.reason === "input-change") props.onQuery(value);
        }}
        onValueChange={(item) => {
          if (item) props.onSelect(item.reference, item.key);
        }}
        autoHighlight={!!props.query.trim()}
        disabled={props.disabled}
      >
        <ComboboxInput
          id={props.id}
          aria-label={props.label}
          autoFocus={props.autoFocus}
          dir="ltr"
          placeholder={gt`Search Bitwarden keys and notes`}
          maxLength={256}
          autoComplete="off"
          spellCheck={false}
          startAddon={<SearchIcon aria-hidden />}
        />
        <ComboboxPopup className="w-(--anchor-width)">
          <ComboboxEmpty>
            {loading
              ? gt`Loading Bitwarden keys…`
              : (data?.error ??
                (result._tag === "Failure"
                  ? gt`Could not load Bitwarden keys.`
                  : gt`No matching Bitwarden keys.`))}
          </ComboboxEmpty>
          <ComboboxList scrollAreaClassName="max-h-56">
            {(option: (typeof options)[number]) => (
              <ComboboxItem key={option.reference} value={option}>
                <KeyRoundIcon aria-hidden />
                <span className="grid min-w-0 gap-0.5">
                  <SharedTooltipTrigger
                    label={option.key}
                    render={<code className="truncate" dir="ltr" />}
                  >
                    {option.key}
                  </SharedTooltipTrigger>
                  {option.note ? (
                    <SharedTooltipTrigger
                      label={option.note}
                      render={
                        <span className="truncate text-xs text-muted-foreground" dir="auto" />
                      }
                    >
                      {option.note}
                    </SharedTooltipTrigger>
                  ) : null}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

function CreateBwsSecret(props: PickerProps & { initialKey: string; cancel: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [key, setKey] = useState(props.initialKey);
  const [note, setNote] = useState("");
  const [value, setValue] = useState("");
  const [project, setProject] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a dismissed picker must never answer a pending request
  useEffect(() => () => pending.current?.abort(), []);
  const { environmentId, provider } = props;
  const result = useAtomValue(bwsClient.projects({ environmentId, input: { provider } }));
  const projects = AsyncResult.getOrElse(result, () => null)?.projects ?? [];
  const projectId = projects.length === 1 ? projects[0]!.id : project;
  const selected = projects.find((candidate) => candidate.id === projectId);
  const create = useAtomCommand(bwsClient.create, { reportFailure: false, reportDefect: false });
  const disabled = props.disabled || saving;
  const save = async () => {
    if (disabled || pending.current || !selected) return;
    const input = bwsCreateInput(provider, selected.id, key, value, note);
    if (!input) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    const response = await create({ environmentId, input }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    pending.current = null;
    setSaving(false);
    const outcome =
      response._tag === "Success" ? response.value : { status: "unconfirmed" as const };
    if (outcome.status === "created") {
      setValue("");
      props.onSelect(outcome.reference, outcome.key);
    } else {
      setError(bwsCreateError(outcome.status, m));
    }
  };
  return (
    <div
      className="grid min-w-0 gap-3"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">
          <T>New Bitwarden secret</T>
        </span>
        <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={props.cancel}>
          <T>Back</T>
        </Button>
      </div>
      {projects.length ? (
        <>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={id + "-project"}>
              <T>Bitwarden project</T>
            </Label>
            <Select
              value={selected?.id ?? null}
              onValueChange={(value) => setProject(value ?? "")}
              disabled={disabled || projects.length === 1}
            >
              <SelectTrigger id={id + "-project"} className="w-full">
                <SelectValue placeholder={gt`Choose a project`}>{selected?.name}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={id + "-key"}>
              <T>Bitwarden key</T>
            </Label>
            <Input
              id={id + "-key"}
              font="mono"
              value={key}
              disabled={disabled}
              autoComplete="off"
              spellCheck={false}
              maxLength={128}
              onChange={(event) => setKey(event.currentTarget.value)}
            />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={id + "-value"}>
              <T>Value</T>
            </Label>
            <Input
              id={id + "-value"}
              type="password"
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              value={value}
              placeholder={gt`Paste the secret`}
              disabled={disabled}
              maxLength={4096}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          </div>
          <Input
            aria-label={gt`Note (optional)`}
            placeholder={gt`Note (optional)`}
            disabled={disabled}
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.currentTarget.value)}
          />
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              type="button"
              disabled={
                disabled || !selected || !bwsCreateInput(provider, projectId, key, value, note)
              }
              onClick={() => void save()}
            >
              {saving ? gt`Saving…` : props.onCreated ? gt`Save and use` : gt`Save to Bitwarden`}
            </Button>
          </div>
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {result.waiting || result._tag === "Initial"
            ? gt`Loading…`
            : bwsCreateError("unavailable", m)}
        </p>
      )}
    </div>
  );
}
