import {
  BWS_KEYS_LIMIT,
  BwsKeyName,
  type BwsKeysQuery,
  type BwsKeysResult,
  type BwsProjectsQuery,
  type BwsCreateInput,
  type BwsCreateResult,
} from "@t3tools/contracts/bws";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Redacted from "effect/Redacted";
import { msg, type M } from "gt-i18n";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createEnvironmentCommand, createEnvironmentQueryAtomFamily } from "./runtime.ts";

const isKey: (value: string) => boolean = Schema.is(BwsKeyName);
const KEY_PREFIX = "bws://";

export function bwsPickerKey(query: string, suggestion = ""): string | undefined {
  const text = query.trim() || suggestion.trim();
  const name = text.startsWith(KEY_PREFIX) ? text.slice(KEY_PREFIX.length) : text;
  if (isKey(name)) return name;
  if (query.trim() !== "") return undefined;
  const suggested = name
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 128);
  return isKey(suggested) ? suggested : undefined;
}

export function bwsCreateInput(
  provider: SecretProviderId,
  projectId: string,
  key: string,
  value: string,
  note: string,
) {
  if (!projectId || !isKey(key.trim()) || !value.trim() || value.length > 4096 || note.length > 500)
    return undefined;
  return { provider, projectId, key: key.trim(), value: Redacted.make(value), note: note.trim() };
}

export function bwsCreateError(
  status: Exclude<(typeof BwsCreateResult.Type)["status"], "created">,
  m: M,
) {
  switch (status) {
    case "exists":
      return m(msg("This key already exists. Choose it or use a different name."));
    case "unavailable":
      return m(
        msg(
          "No writable Bitwarden project is available. Check the provider and project permissions.",
        ),
      );
    case "write_denied":
      return m(
        msg(
          "Bitwarden denied creation. In Secrets Manager → Machine accounts → Projects, check that this account has “Can read, write” for the selected project.",
        ),
      );
    case "unconfirmed":
      return m(msg("Could not confirm creation. Check Bitwarden before trying again."));
  }
}

const noMatch = Atom.make(null);
const noKeys = Atom.make(AsyncResult.initial<typeof BwsKeysResult.Type>());
export function bwsRequestKey(label: string) {
  const name = label.trim().replace(/^bws:\/\//, "");
  return isKey(name) ? name : undefined;
}

export function createBwsClient<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  const read = (query: typeof BwsKeysQuery.Type) =>
    executeConnectedEnvironmentHttpRequest({
      group: "bws",
      method: "GET",
      url: (urls) => urls.keys({ query }),
      timeoutMs: 20_000,
      request: ({ client, headers }) => client.keys({ query, headers }),
    });
  const catalog = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:bws:keys",
    idleTtlMs: 30_000,
    staleTimeMs: 10_000,
    execute: read,
  });
  const lookup = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:bws:lookup",
    idleTtlMs: 0,
    execute: ({ typing, ...query }: typeof BwsKeysQuery.Type & { typing?: boolean }) =>
      typing ? read(query).pipe(Effect.delay("150 millis")) : read(query),
  });
  const search = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((provider: SecretProviderId) => {
      const index = catalog({ environmentId, input: { provider } });
      return Atom.family((q: string) => {
        if (!q) return index;
        const needle = q.toLowerCase();
        return Atom.make((get) => {
          const result = get(index);
          if (result._tag !== "Success") return result;
          // A full page may omit a match. Only then does typing need a server search.
          if (result.value.keys.length >= BWS_KEYS_LIMIT)
            return get(lookup({ environmentId, input: { provider, q, typing: true } }));
          return AsyncResult.map(result, (data) => {
            const matches = data.keys.filter(
              ({ key, note }) =>
                key.toLowerCase().includes(needle) || note.toLowerCase().includes(needle),
            );
            const exact = matches.find((entry) => entry.key === q);
            return {
              ...data,
              keys: exact ? [exact, ...matches.filter((entry) => entry !== exact)] : matches,
            };
          });
        });
      });
    }),
  );
  return {
    keys({
      environmentId,
      input,
      disabled,
    }: {
      environmentId: EnvironmentId;
      input: { provider: SecretProviderId; q: string };
      disabled?: boolean;
    }) {
      return disabled ? noKeys : search(environmentId)(input.provider)(input.q);
    },
    match(environmentId: EnvironmentId, provider: SecretProviderId | undefined, label: string) {
      const q = bwsRequestKey(label);
      if (!provider || !q) return noMatch;
      return Atom.map(lookup({ environmentId, input: { provider, q } }), (result) => {
        if (result.waiting || result._tag === "Initial") return undefined;
        const matches = AsyncResult.getOrElse(result, () => null)?.keys.filter(
          (row) => row.key === q,
        );
        return matches?.length === 1 ? matches[0] : null;
      });
    },
    projects: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:bws:projects",
      idleTtlMs: 0,
      execute: (query: typeof BwsProjectsQuery.Type) =>
        executeConnectedEnvironmentHttpRequest({
          group: "bws",
          method: "GET",
          url: (urls) => urls.projects({ query }),
          timeoutMs: 20_000,
          request: ({ client, headers }) => client.projects({ query, headers }),
        }),
    }),
    create: createEnvironmentCommand(runtime, {
      label: "environment-data:bws:create",
      execute: (payload: typeof BwsCreateInput.Type, registry, environmentId) =>
        executeConnectedEnvironmentHttpRequest({
          group: "bws",
          method: "POST",
          url: (urls) => urls.create(),
          timeoutMs: 65_000,
          request: ({ client, headers }) => client.create({ payload, headers }),
        }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.status !== "unavailable" && result.status !== "write_denied") {
                registry.refresh(catalog({ environmentId, input: { provider: payload.provider } }));
              }
            }),
          ),
        ),
    }),
  };
}
