import * as NodeWorkerThreads from "node:worker_threads";
import * as Api from "@t3tools/contracts/pipelineReadingPath";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ReadingPathSourceError } from "./gitSource.ts";

export type NavigationInput = typeof Api.InspectRequest.Type | typeof Api.SearchRequest.Type;
export interface NavigationMessage {
  id: number;
  input: NavigationInput;
  workspace?: { cwd: string; files: readonly string[]; changed: readonly string[] };
}
interface WorkerReply {
  id: number;
  value?: unknown;
  missing?: boolean;
  error?: string;
}
const decodeInspection = Schema.decodeUnknownEffect(Api.Inspection);
const decodeResults = Schema.decodeUnknownEffect(Api.SearchResults);

const SEARCH_WORKER_MAX_OLD_SPACE_MB = 512;
const INSPECT_WORKER_MAX_OLD_SPACE_MB = 1024;

export const makeNavigation = Effect.gen(function* () {
  const url = new URL(
    import.meta.url.endsWith(".ts")
      ? "../../diff-navigation-worker.ts"
      : "./diff-navigation-worker.mjs",
    import.meta.url,
  );

  // Separate search and TypeScript inspection into dedicated workers so heavy
  // type-checking never blocks or OOM-kills Cmd+P text search.
  function makeLane(maxOldGenerationSizeMb: number) {
    let worker: NodeWorkerThreads.Worker | undefined;
    let sequence = 0;
    const known = new Set<string>();
    const pending = new Map<
      number,
      { resolve: (reply: WorkerReply) => void; reject: (error: unknown) => void }
    >();
    function stop(reason: unknown = new Error("Navigation stopped")) {
      const running = worker;
      worker = undefined;
      known.clear();
      for (const request of pending.values()) request.reject(reason);
      pending.clear();
      return running?.terminate();
    }
    function start() {
      const running = new NodeWorkerThreads.Worker(url, {
        resourceLimits: { maxOldGenerationSizeMb },
      });
      running.on("message", (reply: WorkerReply) => {
        if (reply.missing) known.clear();
        const request = pending.get(reply.id);
        pending.delete(reply.id);
        request?.resolve(reply);
      });
      running.on("error", (error) => {
        if (worker === running) void stop(error);
      });
      running.on("exit", (code) => {
        if (worker === running) {
          void stop(new Error(`Navigation worker exited with code ${code}`));
        }
      });
      running.unref();
      return running;
    }
    function post(
      cwd: string,
      data: Api.WorkspaceSnapshot,
      input: NavigationInput,
      signal: AbortSignal,
      forceWorkspace: boolean,
    ) {
      return new Promise<WorkerReply>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("Navigation aborted"));
          return;
        }
        worker ??= start();
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        signal.addEventListener("abort", () => pending.delete(id), { once: true });
        const sendWorkspace = forceWorkspace || !known.has(input.snapshot);
        worker.postMessage(
          {
            id,
            input,
            ...(sendWorkspace
              ? {
                  workspace: {
                    cwd,
                    files: data.files,
                    changed: data.changes.map((change) => change.path),
                  },
                }
              : {}),
          } satisfies NavigationMessage,
          [],
        );
        known.add(input.snapshot);
        if (known.size > 12) known.delete(known.values().next().value!);
      });
    }
    const run = Effect.fn("DiffWorkbench.navigation")(function* (
      cwd: string,
      data: Api.WorkspaceSnapshot,
      input: NavigationInput,
    ) {
      return yield* Effect.tryPromise({
        try: async (signal) => {
          let reply = await post(cwd, data, input, signal, false);
          if (reply.missing) {
            reply = await post(cwd, data, input, signal, true);
          }
          if (reply.missing) throw new Error("Navigation workspace missing");
          if (reply.error !== undefined) throw new Error(reply.error);
          return reply.value;
        },
        catch: (cause) => new ReadingPathSourceError({ code: "workspace", cause }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: "25 seconds",
          orElse: () =>
            Effect.fail(
              new ReadingPathSourceError({ code: "limit", cause: "Navigation deadline" }),
            ),
        }),
      );
    });
    return { run, stop };
  }

  const searchLane = makeLane(SEARCH_WORKER_MAX_OLD_SPACE_MB);
  const inspectLane = makeLane(INSPECT_WORKER_MAX_OLD_SPACE_MB);
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      await Promise.all([searchLane.stop(), inspectLane.stop()]);
    }),
  );
  return {
    inspect: (cwd: string, data: Api.WorkspaceSnapshot, input: typeof Api.InspectRequest.Type) =>
      inspectLane.run(cwd, data, input).pipe(Effect.flatMap(decodeInspection)),
    search: (cwd: string, data: Api.WorkspaceSnapshot, input: typeof Api.SearchRequest.Type) =>
      searchLane.run(cwd, data, input).pipe(Effect.flatMap(decodeResults)),
  };
});
