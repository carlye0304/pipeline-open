import {
  bwsMessageName,
  configuredSecretSources,
  defaultSecretSource,
  bwsReferencePrivacyNote,
  detectPastedSecret,
  pastedSecretNameProblem,
  secretRequestPrivacyNote,
  secretRequestReference,
  type PastedSecretSource,
  type SecretRequestSource,
} from "@t3tools/client-runtime/secret-request";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { EyeIcon, EyeOffIcon, LockKeyholeIcon } from "lucide-react";
import { useId, useState } from "react";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Label } from "../ui/label";
import { SecretInput } from "../settings/SecretInput";
import { BwsKeyPicker } from "../settings/BwsKeyPicker";
import { ChatSecretSourceTabs, SecretSourceSelect } from "../settings/SecretSourceInput";

const EXAMPLE_KEY_NAME = "API_KEY";
const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];
const EMPTY_SECRET_PROVIDERS: ServerSettings["secretProviders"] = {};

function usePastedSecretSources(environmentId: EnvironmentId) {
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const supportsReferences = useAtomValue(
    configAtom,
    (config) =>
      hasFeatureFlag(config, "secretProviders") && config?.pastedSecretReferences === true,
  );
  const secretProviders = useAtomValue(
    configAtom,
    (config) => config?.settings.secretProviders ?? EMPTY_SECRET_PROVIDERS,
  );
  const messages = useMessages();
  // The server reads a reference only for this scope; without it the dialog is typed.
  const canUseReferences = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return canUseReferences && supportsReferences
    ? configuredSecretSources(secretProviders, messages)
    : NO_SOURCES;
}

/** Adds a key to the message on purpose, typed or read from a secret provider. */
export function AddSecretDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly takenNames: readonly string[];
  readonly onAdd: (name: string, secret: PastedSecretSource) => void;
  readonly close: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerDocument = useOwnerWindow().document;
  const formId = useId();
  const sources = usePastedSecretSources(props.environmentId);
  const [sourceId, setSourceId] = useState<SecretProviderId | null>();
  const source =
    sources.find(
      (candidate) =>
        candidate.id === (sourceId === undefined ? defaultSecretSource(sources) : sourceId),
    ) ?? null;
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const valueLabel = gt({ context: "noun, the secret's value" })`Value`;
  const trimmedValue = value.trim();
  const trimmedName = name.trim();
  const problem =
    trimmedName === "" ? null : pastedSecretNameProblem(trimmedName, props.takenNames);
  const canAdd =
    (source === null ? trimmedValue !== "" : reference.trim() !== "") &&
    trimmedName !== "" &&
    problem === null;
  const selectSource = (next: SecretProviderId | null) => {
    if (next === (source?.id ?? null)) return;
    setSourceId(next);
    setRevealed(false);
    setReference("");
    setReferenceError(null);
    if (!nameEdited) setName(next === null ? (detectPastedSecret(value)?.name ?? "") : "");
  };
  const bitwarden = sources.length === 1 && sources[0]?.kind === "bws" ? sources[0] : null;
  const sourceSelect =
    sources.length > 0 && !bitwarden ? (
      <SecretSourceSelect
        value={source?.id ?? null}
        sources={sources}
        label={gt({ context: "noun, the secret's value" })`Value`}
        onValueChange={selectSource}
      />
    ) : null;
  const submit = () => {
    if (!canAdd) return;
    if (source === null) {
      // A pasted `NAME=value` line saves only the key.
      props.onAdd(trimmedName, { value: detectPastedSecret(trimmedValue)?.value ?? trimmedValue });
    } else {
      const parsed = secretRequestReference(source, reference);
      if (parsed === undefined) {
        setReferenceError(source.invalidReferenceMessage);
        return;
      }
      props.onAdd(trimmedName, { reference: parsed });
    }
    props.close();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.close()}>
      <DialogPopup
        className="max-w-md"
        initialFocus={() => ownerDocument.getElementById(`${formId}-value`) ?? true}
      >
        <DialogHeader>
          <DialogTitle>
            <T>Add a secret</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {bitwarden ? (
              <ChatSecretSourceTabs
                bitwarden={bitwarden}
                source={source}
                label={gt({ context: "noun, the secret's value" })`Value`}
                selectSource={selectSource}
              />
            ) : null}
            <div className="grid min-w-0 gap-1.5">
              <Label className={bitwarden ? "sr-only" : undefined} htmlFor={`${formId}-value`}>
                <T>Value</T>
              </Label>
              <div className="flex min-w-0 items-center gap-1.5">
                {source?.kind === "bws" ? null : sourceSelect}
                <div className="min-w-0 flex-1">
                  {source === null ? (
                    <InputGroup>
                      <SecretInput
                        unstyled
                        revealed={revealed}
                        id={`${formId}-value`}
                        autoFocus
                        placeholder={gt`Paste the secret`}
                        maxLength={4096}
                        value={value}
                        onChange={(event) => {
                          const next = event.currentTarget.value;
                          setSourceId(null);
                          setValue(next);
                          if (!nameEdited) setName(detectPastedSecret(next)?.name ?? "");
                        }}
                      />
                      <InputGroupAddon align="inline-end">
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Show ${{ label: valueLabel }}`}
                          aria-pressed={revealed}
                          // Keep focus, and the caret, in the input.
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => setRevealed((current) => !current)}
                        >
                          {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
                        </Button>
                      </InputGroupAddon>
                    </InputGroup>
                  ) : source.kind === "bws" ? (
                    <BwsKeyPicker
                      autoFocus
                      leadingAddon={sourceSelect}
                      onClear={() => {
                        setReference("");
                        if (!nameEdited) setName("");
                      }}
                      key={source.id}
                      id={`${formId}-value`}
                      label={gt`Bitwarden key`}
                      environmentId={props.environmentId}
                      provider={source.id}
                      reference={reference}
                      suggestion={name}
                      onSelect={(next, key) => {
                        setReference(next);
                        setReferenceError(null);
                        if (!nameEdited) setName(bwsMessageName(key, props.takenNames));
                      }}
                    />
                  ) : (
                    <Input
                      key={source.id}
                      id={`${formId}-value`}
                      autoFocus
                      font="mono"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder={source.referencePlaceholder}
                      value={reference}
                      aria-invalid={referenceError !== null || undefined}
                      onChange={(event) => {
                        setReference(event.currentTarget.value);
                        setReferenceError(null);
                      }}
                    />
                  )}
                </div>
              </div>
              {referenceError !== null ? (
                <p role="alert" className="text-sm text-destructive">
                  {referenceError}
                </p>
              ) : null}
            </div>
            {source?.kind !== "bws" || reference ? (
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${formId}-name`}>
                  <T>Name</T>
                </Label>
                <Input
                  id={`${formId}-name`}
                  font="mono"
                  placeholder={EXAMPLE_KEY_NAME}
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  onChange={(event) => {
                    setName(event.currentTarget.value);
                    setNameEdited(true);
                  }}
                />
                {problem === "taken" ? (
                  <p className="text-sm text-warning-foreground">
                    <T>This message already has a key with that name.</T>
                  </p>
                ) : problem === "invalid" ? (
                  <p className="text-sm text-muted-foreground">
                    <T>
                      Use letters, digits and underscores, starting with a letter or underscore.
                    </T>
                  </p>
                ) : null}
              </div>
            ) : null}
            <DialogDescription>
              <span className="flex items-start gap-2 text-xs leading-4">
                <LockKeyholeIcon aria-hidden className="mt-px size-3.5 shrink-0" />
                {source?.kind === "bws"
                  ? bwsReferencePrivacyNote(messages)
                  : secretRequestPrivacyNote({ delivery: "file" }, messages)}
              </span>
            </DialogDescription>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button type="button" variant="ghost" onClick={props.close}>
            <T>Cancel</T>
          </Button>
          {source?.kind !== "bws" || reference ? (
            <Button type="submit" form={formId} disabled={!canAdd}>
              <T>Add to message</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
