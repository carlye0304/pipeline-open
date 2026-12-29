import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import {
  PipelineKnowledgeConflict,
  PipelineKnowledgeInvalid,
  PipelineKnowledgeMissing,
} from "@t3tools/contracts/pipelineKnowledge";
import { parseReferenceUri } from "@t3tools/shared/pipelineReferences";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import {
  annotateEnvironmentRequest,
  appendNoStoreHeader,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { confirmFormal } from "./crystal/confirm.ts";
import * as Crystals from "./crystal/service.ts";
import * as Links from "./references/links.ts";
import * as Registry from "./references/registry.ts";
import * as Scratch from "./references/scratch.ts";

const scope = Effect.fn("pipelineKnowledge.authorize")(function* (
  endpoint: string,
  permission: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
  threadId?: string,
) {
  yield* annotateEnvironmentRequest(endpoint);
  const principal = yield* requireEnvironmentScope(permission);
  yield* appendNoStoreHeader;
  return {
    canReadBws: principal.scopes.has(AuthProvidersManageScope),
    canReadFiles: principal.scopes.has(AuthFilesystemReadScope),
    ...(threadId === undefined ? {} : { threadId }),
  };
});

type ScopeAuth = Effect.Success<ReturnType<typeof scope>>;
type KnowledgeFailure =
  | PipelineKnowledgeInvalid
  | PipelineKnowledgeMissing
  | PipelineKnowledgeConflict
  | SqlError.SqlError;

const handle = <A>(
  endpoint: string,
  permission: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
  run: (auth: ScopeAuth) => Effect.Effect<A, KnowledgeFailure>,
  threadId?: string,
) =>
  scope(endpoint, permission, threadId).pipe(
    Effect.flatMap(run),
    Effect.catchTags({ SqlError: (error) => failEnvironmentInternal("internal_error", error) }),
  );

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pipelineKnowledge",
  Effect.fnUntraced(function* (handlers) {
    const registry = yield* Registry.ReferenceRegistry;
    const links = yield* Links.ReferenceLinks;
    const crystals = yield* Crystals.CrystalService;
    const scratch = yield* Scratch.ScratchReferences;
    const sql = yield* SqlClient.SqlClient;
    return handlers
      .handle("search", ({ endpoint, query }) =>
        handle(
          endpoint.identifier,
          AuthOrchestrationReadScope,
          (auth) => registry.search(query, auth),
          query.threadId,
        ),
      )
      .handle("resolve", ({ endpoint, query }) =>
        handle(
          endpoint.identifier,
          AuthOrchestrationReadScope,
          (auth) => registry.resolve(query.uri, query.full === "true", auth),
          query.threadId,
        ),
      )
      .handle("graph", ({ endpoint, query }) =>
        handle(
          endpoint.identifier,
          AuthOrchestrationReadScope,
          (auth) => registry.graph(query.uri, query.depth === "2" ? 2 : 1, auth),
          query.threadId,
        ),
      )
      .handle("backlinks", ({ endpoint, query }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () =>
          registry.backlinks(query.uri),
        ),
      )
      .handle("outlinks", ({ endpoint, query }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () => {
          const ref = parseReferenceUri(query.uri);
          return ref
            ? links.outlinks(ref.uri)
            : Effect.fail(new PipelineKnowledgeInvalid({ code: "invalid_uri" }));
        }),
      )
      .handle("addLink", ({ endpoint, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () => links.addManual(payload)),
      )
      .handle("removeLink", ({ endpoint, query }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () => links.removeManual(query)),
      )
      .handle("editSnippet", ({ endpoint, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () =>
          scratch.editSnippet(payload),
        ),
      )
      .handle("overview", ({ endpoint }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () => crystals.overview()),
      )
      .handle("config", ({ endpoint }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () => crystals.config()),
      )
      .handle("setConfig", ({ endpoint, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () =>
          crystals.setConfig(payload),
        ),
      )
      .handle("crystal", ({ endpoint, params }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () => crystals.detail(params.id)),
      )
      .handle("crystalAction", ({ endpoint, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () => crystals.act(payload)),
      )
      .handle("confirm", ({ endpoint, params, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () =>
          confirmFormal(params.id, payload).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(Links.ReferenceLinks, links),
          ),
        ),
      )
      .handle("scratch", ({ endpoint, query }) =>
        handle(endpoint.identifier, AuthOrchestrationReadScope, () => scratch.list(query.threadId)),
      )
      .handle("capture", ({ endpoint, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () => scratch.capture(payload)),
      )
      .handle("promote", ({ endpoint, params, payload }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () =>
          scratch.promote(params.id, payload),
        ),
      )
      .handle("removeScratch", ({ endpoint, params }) =>
        handle(endpoint.identifier, AuthOrchestrationOperateScope, () => scratch.remove(params.id)),
      );
  }),
);
