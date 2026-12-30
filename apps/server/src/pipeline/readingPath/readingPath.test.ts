import { assert, describe, it } from "@effect/vitest";
import { parseReadingChain } from "@t3tools/contracts/pipelineReadingPath";
import { EnvironmentId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { VcsProcessSpawnError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { makeThread, threadCreatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Projects from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { layerKnowledgeTest } from "../knowledge.testkit.ts";
import * as ReadingPath from "./service.ts";

const projectId = ProjectId.make("reading-path-project");
const isMcpInvalidParams = Schema.is(McpSchema.InvalidParams);
const timestamp = "2026-12-28T00:00:00.000Z";
const offline = Layer.succeed(VcsProcess.VcsProcess, {
  run: ({ operation, command, cwd }) =>
    Effect.fail(
      new VcsProcessSpawnError({
        operation,
        command,
        cwd,
        cause: new Error("Offline GitHub fixture"),
      }),
    ),
});
const layer = ReadingPath.layer.pipe(
  Layer.provide(WorkspaceEntries.layer),
  Layer.provide(WorkspacePaths.layer),
  Layer.provideMerge(Projects.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(offline),
  Layer.provideMerge(layerKnowledgeTest),
);

const createProject = Effect.fn("ReadingPathTest.createProject")(function* (
  workspaceRoot: string,
  trackedFolders: { path: string; name: string }[],
) {
  const projects = yield* Projects.ProjectStoreV2;
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: projectId,
    sequence: 1,
    eventId: EventId.make("reading-path-project-created"),
    type: "project.created",
    occurredAt: timestamp,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId,
      title: "Code",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      trackedFolders,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  });
});

const fixture = Effect.fn("ReadingPathTest.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "pipeline-reading-test-" }),
  );
  const workspaceRoot = path.join(root, "workspace");
  const repoPath = path.join(root, "service");
  const secondary = path.join(root, "client");
  const runIn = (cwd: string, ...args: string[]) =>
    git.execute({
      operation: "ReadingPathTest.git",
      cwd,
      args,
      env: { GIT_AUTHOR_DATE: timestamp, GIT_COMMITTER_DATE: timestamp },
    });
  const run = (...args: string[]) => runIn(repoPath, ...args);
  const write = (file: string, text: string) => fs.writeFileString(path.join(repoPath, file), text);
  const commit = (cwd: string, message: string) =>
    runIn(
      cwd,
      "-c",
      "user.name=Alex Chen",
      "-c",
      "user.email=reading-path@example.test",
      "commit",
      "-m",
      message,
    );

  for (const folder of [workspaceRoot, repoPath, secondary]) yield* fs.makeDirectory(folder);
  for (const folder of [repoPath, secondary]) yield* runIn(folder, "init", "-b", "main");
  yield* createProject(workspaceRoot, [
    { path: repoPath, name: "service" },
    { path: secondary, name: "client" },
  ]);

  const writeCaller = (increment: number) =>
    write(
      "a.ts",
      'import { b as target } from "./b.ts";\nimport { bridge } from "./bridge.js";\n' +
        "export function a(value: number) {\n" +
        "  return target(value) + bridge(value) + " +
        increment +
        ";\n}\n",
    );
  yield* writeCaller(0);
  yield* write("README.md", "Call `b(value)` for the result.\n");
  yield* write(
    "b.ts",
    "export function b(value: number) {\n  return value;\n}\n" +
      Array.from({ length: 12 }, (_, index) => "// unchanged " + index).join("\n") +
      "\n",
  );
  yield* write(
    "bridge.ts",
    'import * as math from "./b";\nexport const bridge = (value: number) => math.b(value);\n',
  );
  yield* write(
    "a.test.ts",
    'import { a } from "./a";\nexport function checkA() { return a(1) === 2; }\n',
  );
  yield* write("config.json", '{"enabled":false}\n');
  yield* run("add", ".");
  yield* commit(repoPath, "base");
  const baseSha = (yield* run("rev-parse", "HEAD")).stdout.trim();
  yield* run("switch", "-c", "feature");
  yield* writeCaller(1);
  yield* write(
    "b.ts",
    "export function b(value: number) {\n  return value * 2;\n}\n" +
      Array.from({ length: 12 }, (_, index) => "// unchanged " + index).join("\n") +
      "\n",
  );
  yield* write(
    "a.test.ts",
    'import { a } from "./a";\nexport function checkA() { return a(1) === 5; }\n',
  );
  yield* write("config.json", '{"enabled":true}\n');
  yield* fs.writeFile(path.join(repoPath, "asset.bin"), new Uint8Array([0, 14, 35]));
  yield* write("empty.json", "");
  yield* run("add", ".");
  yield* commit(repoPath, "feature");
  yield* fs.writeFileString(path.join(secondary, "widget.py"), "def widget():\n    return 1\n");
  yield* runIn(secondary, "add", ".");
  yield* commit(secondary, "client base");
  return { fs, path, root, repoPath, secondary, run, runIn, commit, baseSha };
});

describe("Code workbench", () => {
  it.live("browses a plain project without Git and reads its files without changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "code-folder-" });
      yield* fs.makeDirectory(path.join(root, "src"));
      yield* fs.writeFileString(path.join(root, "src", "a.ts"), "const a = 1;");
      yield* fs.writeFileString(path.join(root, ".env"), "ignored");
      yield* createProject(root, []);
      const service = yield* ReadingPath.ReadingPathService;
      const workspace = yield* service.workspace({ projectId });
      assert.deepEqual(workspace.files, ["src/a.ts"]);
      assert.isEmpty(workspace.changes);
      const file = yield* service.document({
        projectId,
        snapshot: workspace.snapshot,
        path: "src/a.ts",
      });
      assert.equal(file.head, "const a = 1;");
      assert.equal(file.base, file.head);
      assert.isEmpty(file.hunks);
    }).pipe(Effect.provide(layer)),
  );

  it.live("binds full documents and language navigation to one mounted checkout", () =>
    Effect.gen(function* () {
      const repo = yield* fixture();
      const service = yield* ReadingPath.ReadingPathService;
      const workspace = yield* service.workspace({ projectId, service: "service" });
      assert.equal(workspace.mergeBase, repo.baseSha);
      assert.equal(workspace.services.length, 2);
      const request = { projectId, snapshot: workspace.snapshot };
      const file = yield* service.document({ ...request, path: "b.ts" });
      assert.include(file.base, "return value;");
      assert.include(file.head, "return value * 2;");
      assert.include(file.head, "// unchanged 11");
      assert.equal(file.hunks[0]?.first, 2);
      const result = yield* service.inspect({
        ...request,
        path: "a.ts",
        operation: "definition",
        line: 4,
        column: 10,
      });
      assert.equal(result.engine, "TypeScript");
      assert.equal(result.definition?.path, "b.ts");
      assert.equal(result.definition?.line, 1);
      const usages = yield* service.inspect({
        ...request,
        path: "b.ts",
        operation: "references",
        line: 1,
        column: 17,
      });
      assert.equal(usages.titleSignature, "Function b(number)");
      assert.isTrue(usages.references.some((hit) => hit.path === "a.ts" && hit.kind === "call"));
      assert.isTrue(
        usages.references.some((hit) => hit.path === "README.md" && hit.kind === "comment"),
      );
      const vision = yield* service.inspect({
        ...request,
        path: "b.ts",
        operation: "vision",
        line: 1,
        column: 1,
      });
      assert.equal(vision.vision[0]?.author, "Alex Chen");
      assert.equal(vision.vision[0]?.name, "b");
      assert.equal(vision.vision[0]?.line, 1);
      const search = { ...request, query: "bridge" };
      const all = yield* service.search({ ...search, changed: false });
      assert.sameMembers([...new Set(all.map((hit) => hit.path))], ["a.ts", "bridge.ts"]);
      const changed = yield* service.search({ ...search, changed: true });
      assert.deepEqual(
        changed,
        all.filter((hit) => hit.path === "a.ts"),
      );
      assert.isNotEmpty(changed);
      const client = yield* service.workspace({ projectId, service: "client" });
      assert.isEmpty(client.changes);
      for (const path of ["widget.py", "asset.bin", "../config.json"]) {
        const failure = yield* Effect.flip(service.document({ ...request, path }));
        assert.equal(failure._tag, "ReadingPathInvalid");
      }
      const other = { ...request, projectId: ProjectId.make("other"), path: "a.ts" };
      assert.equal((yield* Effect.flip(service.document(other)))._tag, "ReadingPathConflict");
      yield* repo.run("switch", "main");
      assert.equal(
        (yield* Effect.flip(service.search({ ...search, changed: false })))._tag,
        "ReadingPathConflict",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.live(
    "lazily resolves definitions, references, and search on large multi-tsconfig workspaces",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "code-large-monorepo-" }),
        );
        yield* fs.makeDirectory(path.join(root, "packages", "core", "src"), { recursive: true });
        yield* fs.makeDirectory(path.join(root, "packages", "filler", "src"), { recursive: true });
        yield* fs.makeDirectory(path.join(root, "apps", "other", "src"), { recursive: true });
        yield* fs.writeFileString(
          path.join(root, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              module: "NodeNext",
              moduleResolution: "NodeNext",
              allowImportingTsExtensions: true,
              noEmit: true,
              paths: {
                "@acme/core": ["./packages/core/src/index.ts"],
              },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(root, "apps", "other", "tsconfig.json"),
          JSON.stringify({ compilerOptions: { noEmit: true } }),
        );
        yield* fs.writeFileString(
          path.join(root, "packages", "core", "src", "paths.ts"),
          "export function resolvePath(value: string) {\n  return value.trim();\n}\n",
        );
        yield* fs.writeFileString(
          path.join(root, "packages", "core", "src", "index.ts"),
          'export { resolvePath } from "./paths.ts";\n',
        );
        yield* fs.writeFileString(
          path.join(root, "packages", "core", "src", "sdk.ts"),
          'import { resolvePath as normalizePath } from "@acme/core";\nexport function boot(dir: string) {\n  return normalizePath(dir);\n}\n',
        );
        // Exceed SMALL_TS_PROJECT_LIMIT (400) so candidate-scoped reference lookup is exercised.
        for (let i = 0; i < 420; i++) {
          yield* fs.writeFileString(
            path.join(root, "packages", "filler", "src", `f${i}.ts`),
            `export const value${i} = ${i};\n`,
          );
        }
        yield* fs.writeFileString(
          path.join(root, "apps", "other", "src", "unrelated.ts"),
          "export const unrelated = 1;\n",
        );
        yield* createProject(root, []);
        const service = yield* ReadingPath.ReadingPathService;
        const workspace = yield* service.workspace({ projectId });
        const request = { projectId, snapshot: workspace.snapshot };

        const [vision, definition, searchHits] = yield* Effect.all(
          [
            service.inspect({
              ...request,
              path: "packages/core/src/sdk.ts",
              operation: "vision",
              line: 1,
              column: 1,
            }),
            service.inspect({
              ...request,
              path: "packages/core/src/sdk.ts",
              operation: "definition",
              line: 3,
              column: 10,
            }),
            service.search({
              ...request,
              query: "resolvePath",
              changed: false,
            }),
          ],
          { concurrency: "unbounded" },
        );

        assert.equal(vision.engine, "TypeScript");
        assert.equal(vision.vision[0]?.name, "boot");
        assert.equal(definition.engine, "TypeScript");
        assert.equal(definition.definition?.path, "packages/core/src/paths.ts");
        assert.equal(definition.definition?.line, 1);
        assert.isTrue(searchHits.some((hit) => hit.path === "packages/core/src/paths.ts"));
        assert.isTrue(searchHits.some((hit) => hit.path === "packages/core/src/sdk.ts"));

        // Candidate-scoped references on the declaration must find re-exports and aliased calls.
        const refs = yield* service.inspect({
          ...request,
          path: "packages/core/src/paths.ts",
          operation: "references",
          line: 1,
          column: 17,
        });
        assert.isTrue(
          refs.references.some(
            (hit) => hit.path === "packages/core/src/sdk.ts" && hit.kind === "call",
          ),
        );
        assert.isTrue(refs.references.some((hit) => hit.path === "packages/core/src/index.ts"));
      }).pipe(Effect.provide(layer)),
  );

  it.live(
    "discovers linked worktrees and includes committed, staged, unstaged, and untracked changes offline",
    () =>
      Effect.gen(function* () {
        const repo = yield* fixture();
        const service = yield* ReadingPath.ReadingPathService;
        const linked = repo.path.join(repo.root, "client-task");
        yield* repo.runIn(repo.secondary, "worktree", "add", "-b", "task", linked);
        const write = (relative: string, text: string) =>
          repo.fs.writeFileString(repo.path.join(linked, relative), text);
        yield* write("widget.py", "def widget():\n    return 2\n");
        yield* repo.runIn(linked, "add", "widget.py");
        yield* repo.commit(linked, "task commit");
        yield* write("staged.txt", "added to index\n");
        yield* repo.runIn(linked, "add", "staged.txt");
        yield* write("staged.txt", "staged and then edited\n");
        yield* write("loose.txt", "untracked\n");
        yield* write(".env", "DO_NOT_READ=fixture\n");
        yield* repo.fs.symlink(repo.path.join(linked, ".env"), repo.path.join(linked, "link"));
        yield* write("only-staged.txt", "staged\n");
        yield* repo.runIn(linked, "add", "only-staged.txt");
        const sink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make("linked-task");
        const thread = makeThread(threadId, yield* DateTime.now, {
          projectId,
          worktreePath: linked,
        });
        yield* sink.write({ events: [threadCreatedEvent("linked-task-created", thread)] });
        const workspace = yield* service.workspace({ projectId, threadId });
        assert.equal(workspace.active, "client");
        assert.equal(workspace.branch, "task");
        assert.sameMembers(
          workspace.services.map((root) => root.name),
          ["service", "client"],
        );
        assert.sameMembers(
          workspace.changes.map((file) => file.path),
          ["widget.py", "staged.txt", "only-staged.txt", "loose.txt", "link"],
        );
        assert.notInclude(workspace.files, ".env");
        const document = (path: string) =>
          service.document({ projectId, snapshot: workspace.snapshot, path });
        const widget = yield* document("widget.py");
        assert.include(widget.base, "return 1");
        assert.include(widget.head, "return 2");
        assert.equal((yield* document("staged.txt")).head, "staged and then edited\n");
        assert.equal((yield* document("only-staged.txt")).head, "staged\n");
        assert.equal((yield* document("loose.txt")).head, "untracked\n");
        assert.equal((yield* Effect.flip(document("link")))._tag, "ReadingPathInvalid");
        const main = yield* service.workspace({ projectId, service: "client" });
        assert.equal(main.branch, "main");
        assert.isEmpty(main.changes);
      }).pipe(Effect.provide(layer)),
  );

  it.live("resolves a GitHub PR from matching local pull refs with the forge CLI offline", () =>
    Effect.gen(function* () {
      const repo = yield* fixture();
      const service = yield* ReadingPath.ReadingPathService;
      yield* repo.run("remote", "add", "origin", "https://github.com/example/reading.git");
      yield* repo.run("update-ref", "refs/pull/37/head", "HEAD");
      yield* repo.run("update-ref", "refs/pull/37/base", repo.baseSha);
      const target = { projectId, service: "example/reading", pullNumber: 37 };
      const workspace = yield* service.workspace(target);
      assert.equal(workspace.pull?.number, 37);
      assert.equal(workspace.mergeBase, repo.baseSha);
      const file = yield* service.document({
        projectId,
        snapshot: workspace.snapshot,
        path: "b.ts",
      });
      assert.equal(file.hunks[0]?.first, 2);
      yield* repo.run("update-ref", "refs/pull/37/head", repo.baseSha);
      assert.equal((yield* Effect.flip(service.workspace(target)))._tag, "ReadingPathInvalid");
      assert.equal(
        (yield* Effect.flip(service.workspace({ ...target, pullNumber: 38 })))._tag,
        "ReadingPathInvalid",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.live("skips GitHub PR probes on main and caches feature-branch probes", () =>
    Effect.gen(function* () {
      let ghCalls = 0;
      const recording = Layer.succeed(VcsProcess.VcsProcess, {
        run: ({ command }) => {
          if (command === "gh") ghCalls += 1;
          return Effect.succeed({
            stdout: "[]",
            stderr: "",
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdoutTruncated: false,
            stderrTruncated: false,
          });
        },
      });
      const testLayer = ReadingPath.layer.pipe(
        Layer.provide(WorkspaceEntries.layer),
        Layer.provide(WorkspacePaths.layer),
        Layer.provideMerge(Projects.layer),
        Layer.provideMerge(GitVcsDriver.layer),
        Layer.provide(recording),
        Layer.provideMerge(layerKnowledgeTest),
      );
      yield* Effect.gen(function* () {
        const repo = yield* fixture();
        const service = yield* ReadingPath.ReadingPathService;
        yield* repo.run("remote", "add", "origin", "https://github.com/example/reading.git");
        yield* repo.runIn(
          repo.secondary,
          "remote",
          "add",
          "origin",
          "https://github.com/example/client.git",
        );

        // On main, gh pr list must not run at all.
        yield* repo.run("switch", "main");
        yield* service.workspace({ projectId, service: "service" });
        assert.equal(ghCalls, 0);

        // On a feature branch, gh runs once and subsequent refreshes hit the cache.
        yield* repo.run("switch", "feature");
        yield* service.workspace({ projectId, service: "service" });
        assert.equal(ghCalls, 1);
        yield* service.workspace({ projectId, service: "service", revision: "rev-2" });
        assert.equal(ghCalls, 1);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.live("validates reading chains across mounted repos, worktrees, and plain folders", () =>
    Effect.gen(function* () {
      const repo = yield* fixture();
      const service = yield* ReadingPath.ReadingPathService;
      yield* repo.fs.writeFileString(repo.path.join(repo.repoPath, ".env"), "SECRET=1\n");
      yield* repo.fs.symlink(
        repo.path.join(repo.repoPath, ".env"),
        repo.path.join(repo.repoPath, "secret-link.ts"),
      );

      const built = yield* service.readingChain({
        projectId,
        kind: "feature",
        slices: [
          {
            label: "Slice A",
            title: "Core call path",
            steps: [
              {
                symbol: "a",
                kind: "function",
                path: "./a.ts",
                line: 3,
                children: [
                  { symbol: "b", kind: "function", path: "b.ts", line: 1 },
                  { symbol: "widget", kind: "function", path: "client/widget.py", line: 1 },
                ],
              },
            ],
          },
        ],
      });
      assert.equal(built.kind, "feature");
      assert.equal(built.sliceCount, 1);
      assert.equal(built.stepCount, 3);
      assert.sameMembers([...built.repositories], ["service", "client"]);
      assert.isTrue(built.markdownBlock.startsWith("```reading-chain\n"));
      assert.isTrue(built.markdownBlock.endsWith("\n```"));
      const json = built.markdownBlock.slice("```reading-chain\n".length, -"\n```".length);
      const parsed = parseReadingChain(json);
      assert.isNotNull(parsed);
      assert.deepEqual(parsed, {
        kind: "feature",
        slices: [
          {
            label: "Slice A",
            title: "Core call path",
            steps: [
              {
                symbol: "a",
                kind: "function",
                service: "service",
                path: "a.ts",
                line: 3,
                children: [
                  { symbol: "b", kind: "function", service: "service", path: "b.ts", line: 1 },
                  {
                    symbol: "widget",
                    kind: "function",
                    service: "client",
                    path: "widget.py",
                    line: 1,
                  },
                ],
              },
            ],
          },
        ],
      });

      const invalid = yield* Effect.flip(
        service.readingChain({
          projectId,
          kind: "pr",
          slices: [
            {
              title: "Broken chain",
              steps: [
                { symbol: "missing", kind: "function", path: "does-not-exist.ts", line: 1 },
                { symbol: "oob", kind: "function", path: "a.ts", line: 999 },
                { symbol: "env", kind: "const", path: ".env", line: 1 },
                { symbol: "symlink", kind: "const", path: "secret-link.ts", line: 1 },
                { symbol: "traversal", kind: "const", path: "../escape.ts", line: 1 },
                { symbol: "badService", kind: "function", service: "nope", path: "a.ts", line: 1 },
              ],
            },
          ],
        }),
      );
      assert.equal(invalid._tag, "ReadingChainValidationError");
      assert.include(invalid.message, "does-not-exist.ts");
      assert.include(invalid.message, "line 999 is out of range");
      assert.include(invalid.message, '(env): "path" must be a valid repository-relative path');
      assert.include(invalid.message, "secret-link.ts");
      assert.include(
        invalid.message,
        '(traversal): "path" must be a valid repository-relative path',
      );
      assert.include(invalid.message, 'unknown service "nope"');
    }).pipe(Effect.provide(layer)),
  );

  it.live("omits service on plain non-Git folders so ReadingChainCard opens them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "reading-chain-plain-" });
      yield* fs.makeDirectory(path.join(root, "src"));
      yield* fs.writeFileString(path.join(root, "src", "main.ts"), "export const x = 1;\n");
      yield* createProject(root, []);
      const service = yield* ReadingPath.ReadingPathService;
      const built = yield* service.readingChain({
        projectId,
        kind: "feature",
        slices: [
          {
            title: "Plain folder",
            steps: [
              {
                symbol: "x",
                kind: "const",
                service: path.basename(yield* fs.realPath(root)),
                path: "src/main.ts",
                line: 1,
              },
            ],
          },
        ],
      });
      const json = built.markdownBlock.slice("```reading-chain\n".length, -"\n```".length);
      const parsed = parseReadingChain(json);
      assert.isNotNull(parsed);
      assert.isUndefined(parsed?.slices[0]?.steps[0]?.service);
    }).pipe(Effect.provide(layer)),
  );

  it.live("serves reading_chain over MCP for thread callers and rejects outside clients", () => {
    const threadId = ThreadId.make("reading-chain-mcp-thread");
    const mcpLayer = McpHttpServer.layerReadingChainToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provide(
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          getThreadShell: (id: ThreadId) =>
            Effect.succeed(
              id === threadId
                ? {
                    id: threadId,
                    projectId,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    deletedAt: null,
                    archivedAt: null,
                    activeRunId: null,
                    providerInstanceId: ProviderInstanceId.make("antigravity"),
                    pendingBackgroundTasks: [],
                  }
                : null,
            ),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      ),
      Layer.provideMerge(layer),
    );
    const threadScope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("reading-chain-env"),
      requestNamespace: "reading-chain-session",
      thread: {
        threadId,
        providerSessionId: "reading-chain-session",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
    };
    const outsideClientScope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("reading-chain-env"),
      requestNamespace: "client:outside",
      thread: undefined,
      client: { sessionId: "outside", label: "Outside", access: "read-only" },
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
    };
    const mcpClient = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "reading-chain-test", version: "1" },
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "reading-chain-test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    return Effect.gen(function* () {
      yield* fixture();
      const server = yield* McpServer.McpServer;
      const validArgs = {
        kind: "pr",
        slices: [
          {
            label: "Slice 1",
            title: "Updated caller",
            steps: [{ symbol: "a", kind: "function", path: "a.ts", line: 3 }],
          },
        ],
      };

      const ok = yield* server
        .callTool({ name: "reading_chain", arguments: validArgs })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        );
      assert.isNotTrue(ok.isError);
      const structured = ok.structuredContent as { readonly markdownBlock: string };
      assert.isNotNull(
        parseReadingChain(
          structured.markdownBlock.slice("```reading-chain\n".length, -"\n```".length),
        ),
      );

      const bad = yield* server
        .callTool({
          name: "reading_chain",
          arguments: {
            kind: "pr",
            slices: [
              {
                title: "Bad line",
                steps: [{ symbol: "a", kind: "function", path: "a.ts", line: 400 }],
              },
            ],
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
        );
      assert.isTrue(bad.isError);
      assert.include(JSON.stringify(bad.content), "line 400 is out of range");

      const refused = yield* Effect.flip(
        server
          .callTool({ name: "reading_chain", arguments: validArgs })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, outsideClientScope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          ),
      );
      assert.isTrue(isMcpInvalidParams(refused));
      assert.include(refused.message, "not found");
    }).pipe(Effect.provide(mcpLayer));
  });

  it.live(
    "supports symbol search, case/word/regex flags, file masks, directories, and scoped search",
    () =>
      Effect.gen(function* () {
        const repo = yield* fixture();
        const srcDir = repo.path.join(repo.repoPath, "src");
        yield* repo.fs.makeDirectory(srcDir, { recursive: true });
        yield* repo.fs.writeFileString(
          repo.path.join(srcDir, "calc.ts"),
          [
            "export class TaxCalculator {",
            "  calculateTax(amount: number) {",
            "    const tax = amount * 2;",
            "    return tax;",
            "  }",
            "}",
            "",
          ].join("\n"),
        );
        yield* repo.fs.writeFileString(
          repo.path.join(srcDir, "calc.test.ts"),
          "export function checkTax() {\n  return 1;\n}\n",
        );

        const service = yield* ReadingPath.ReadingPathService;
        const workspace = yield* service.workspace({ projectId, service: "service" });
        const request = { projectId, snapshot: workspace.snapshot };

        // Symbol search with camelCase fuzzy matching and kind metadata.
        const camelSymbols = yield* service.search({
          ...request,
          query: "TC",
          changed: false,
          mode: "symbols",
        });
        assert.isTrue(
          camelSymbols.some(
            (hit) =>
              hit.path === "src/calc.ts" &&
              hit.symbolName === "TaxCalculator" &&
              hit.symbolKind === "Class" &&
              hit.line === 1 &&
              hit.endColumn === hit.column + "TaxCalculator".length,
          ),
        );

        const methodSymbols = yield* service.search({
          ...request,
          query: "calculateTax",
          changed: false,
          mode: "symbols",
        });
        assert.isTrue(
          methodSymbols.some(
            (hit) =>
              hit.path === "src/calc.ts" &&
              hit.symbolName === "calculateTax" &&
              hit.symbolKind === "Method" &&
              hit.line === 2,
          ),
        );

        // Case-sensitive and whole-word filtering.
        const caseHits = yield* service.search({
          ...request,
          query: "Tax",
          changed: false,
          caseSensitive: true,
          directory: "src",
        });
        assert.isTrue(caseHits.every((hit) => hit.snippet.includes("Tax")));
        assert.isFalse(caseHits.some((hit) => hit.line === 3));

        const wholeWordHits = yield* service.search({
          ...request,
          query: "tax",
          changed: false,
          caseSensitive: true,
          wholeWord: true,
          directory: "src",
        });
        assert.sameMembers(
          wholeWordHits.map((hit) => hit.line),
          [3, 4],
        );

        // Regex search with exact endColumn and safe handling of invalid patterns.
        const regexHits = yield* service.search({
          ...request,
          query: "return\\s+value\\s*\\*\\s*2",
          changed: false,
          regex: true,
        });
        assert.equal(regexHits.length, 1);
        assert.equal(regexHits[0]?.path, "b.ts");
        assert.equal(regexHits[0]?.line, 2);
        assert.equal(
          (regexHits[0]?.endColumn ?? 0) - (regexHits[0]?.column ?? 0),
          "return value * 2".length,
        );

        const invalidRegexHits = yield* service.search({
          ...request,
          query: "[unclosed",
          changed: false,
          regex: true,
        });
        assert.isEmpty(invalidRegexHits);

        // File masks with exclusions, named scopes, and explicit paths.
        const maskedHits = yield* service.search({
          ...request,
          query: "export",
          changed: false,
          fileMask: "*.ts, !*.test.ts",
        });
        assert.isNotEmpty(maskedHits);
        assert.isTrue(
          maskedHits.every((hit) => hit.path.endsWith(".ts") && !hit.path.endsWith(".test.ts")),
        );

        const testScopeHits = yield* service.search({
          ...request,
          query: "export",
          changed: false,
          scope: "tests",
        });
        assert.sameMembers(
          [...new Set(testScopeHits.map((hit) => hit.path))],
          ["a.test.ts", "src/calc.test.ts"],
        );

        const prodScopeHits = yield* service.search({
          ...request,
          query: "export",
          changed: false,
          scope: "production",
        });
        assert.isFalse(prodScopeHits.some((hit) => hit.path.endsWith(".test.ts")));

        const explicitPathHits = yield* service.search({
          ...request,
          query: "export",
          changed: false,
          paths: ["b.ts"],
        });
        assert.sameMembers([...new Set(explicitPathHits.map((hit) => hit.path))], ["b.ts"]);
      }).pipe(Effect.provide(layer)),
  );
});
