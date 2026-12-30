import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, ProjectId, ThreadId } from "./baseSchemas.ts";

const RepoPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));
const Revision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

export const READING_CHAIN_MAX_CHARS = 100_000;
export const READING_CHAIN_MAX_STEPS = 300;
export const READING_CHAIN_MAX_DEPTH = 12;
export const READING_CHAIN_MAX_LABEL_LENGTH = 500;
export const READING_CHAIN_INVALID_PATH_PATTERN = /(^|\/)\.{1,2}(\/|$)|^\/|\\|[\u0000-\u001f]/;

export const ReadingChainKind = Schema.Literals(["pr", "feature"]);
export type ReadingChainKind = typeof ReadingChainKind.Type;

export interface ReadingChainStep {
  readonly symbol: string;
  readonly kind: string;
  readonly service?: string | undefined;
  readonly path: string;
  readonly line: number;
  readonly children?: ReadonlyArray<ReadingChainStep> | undefined;
}

export interface ReadingChainSlice {
  readonly label?: string | undefined;
  readonly title: string;
  readonly steps: ReadonlyArray<ReadingChainStep>;
}

export interface ReadingChain {
  readonly kind: ReadingChainKind;
  readonly slices: ReadonlyArray<ReadingChainSlice>;
}

export function parseReadingChain(code: string): ReadingChain | null {
  if (code.length > READING_CHAIN_MAX_CHARS) return null;
  const label = (value: unknown): value is string =>
    typeof value === "string" && !!value.trim() && value.length <= READING_CHAIN_MAX_LABEL_LENGTH;
  const record = (item: unknown): item is Record<string, unknown> =>
    typeof item === "object" && item !== null;
  let count = 0;
  function step(value: unknown, depth: number): value is ReadingChainStep {
    return (
      ++count <= READING_CHAIN_MAX_STEPS &&
      depth <= READING_CHAIN_MAX_DEPTH &&
      record(value) &&
      label(value.symbol) &&
      label(value.kind) &&
      (value.service === undefined || label(value.service)) &&
      label(value.path) &&
      !READING_CHAIN_INVALID_PATH_PATTERN.test(value.path) &&
      typeof value.line === "number" &&
      Number.isSafeInteger(value.line) &&
      value.line > 0 &&
      (value.children === undefined ||
        (Array.isArray(value.children) && value.children.every((child) => step(child, depth + 1))))
    );
  }
  try {
    const data: unknown = JSON.parse(code);
    if (
      record(data) &&
      (data.kind === "pr" || data.kind === "feature") &&
      Array.isArray(data.slices) &&
      data.slices.length > 0 &&
      data.slices.every(
        (slice) =>
          record(slice) &&
          label(slice.title) &&
          (slice.label === undefined || slice.label === "" || label(slice.label)) &&
          Array.isArray(slice.steps) &&
          slice.steps.length > 0 &&
          slice.steps.every((item) => step(item, 0)),
      )
    )
      return data as unknown as ReadingChain;
  } catch {
    return null;
  }
  return null;
}
export class ReadingPathInvalid extends Schema.TaggedError<ReadingPathInvalid>()(
  "ReadingPathInvalid",
  { code: Schema.Literals(["project", "repository", "reference", "file"]) },
  { httpApiStatus: 400 },
) {}

export class ReadingPathConflict extends Schema.TaggedError<ReadingPathConflict>()(
  "ReadingPathConflict",
  {},
  { httpApiStatus: 409 },
) {}

export class ReadingPathUnavailable extends Schema.TaggedError<ReadingPathUnavailable>()(
  "ReadingPathUnavailable",
  { code: Schema.Literals(["git", "github", "workspace", "limit"]) },
  { httpApiStatus: 422 },
) {}

export const WorkspaceRequest = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  service: Schema.optionalKey(RepoPath),
  pullNumber: Schema.optionalKey(PositiveInt),
  revision: Schema.optionalKey(Schema.String),
});
const WorkspaceChange = Schema.Struct({
  path: RepoPath,
  oldPath: Schema.optionalKey(RepoPath),
  status: Schema.Literals(["A", "M", "D", "R"]),
  add: NonNegativeInt,
  del: NonNegativeInt,
});
export const WorkspaceSnapshot = Schema.Struct({
  services: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      branch: Schema.String,
      pullNumber: Schema.optionalKey(PositiveInt),
    }),
  ),
  active: Schema.String,
  branch: Schema.String,
  baseRef: Schema.String,
  mergeBase: Schema.String,
  head: Schema.String,
  pull: Schema.NullOr(Schema.Struct({ number: PositiveInt, title: Schema.String })),
  files: Schema.Array(RepoPath),
  changes: Schema.Array(WorkspaceChange),
  snapshot: Revision,
});
export type WorkspaceSnapshot = typeof WorkspaceSnapshot.Type;

const context = { projectId: ProjectId, snapshot: Revision };
export const DocumentRequest = Schema.Struct({ ...context, path: RepoPath });
const Words = Schema.Array(
  Schema.Struct({
    line: PositiveInt,
    from: NonNegativeInt,
    to: NonNegativeInt,
  }),
);
export const WorkbenchDocument = Schema.Struct({
  head: Schema.String,
  base: Schema.String,
  hunks: Schema.Array(
    Schema.Struct({
      first: PositiveInt,
      oldFirst: PositiveInt,
      added: NonNegativeInt,
      removed: NonNegativeInt,
      additions: Words,
      deletions: Words,
    }),
  ),
});
export type WorkbenchDocument = typeof WorkbenchDocument.Type;
export const InspectRequest = Schema.Struct({
  ...context,
  path: RepoPath,
  line: PositiveInt,
  column: PositiveInt,
  operation: Schema.Literals(["hover", "definition", "references", "vision"]),
});
export const SearchRequest = Schema.Struct({
  ...context,
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(180)),
  changed: Schema.Boolean,
  mode: Schema.optionalKey(Schema.Literals(["text", "symbols"])),
  caseSensitive: Schema.optionalKey(Schema.Boolean),
  wholeWord: Schema.optionalKey(Schema.Boolean),
  regex: Schema.optionalKey(Schema.Boolean),
  fileMask: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  directory: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  scope: Schema.optionalKey(Schema.Literals(["all", "changed", "production", "tests"])),
  paths: Schema.optionalKey(Schema.Array(RepoPath).check(Schema.isMaxLength(500))),
});
const Location = Schema.Struct({
  path: RepoPath,
  line: PositiveInt,
  column: PositiveInt,
  endColumn: Schema.optionalKey(PositiveInt),
  snippet: Schema.String,
  imported: Schema.Boolean,
  kind: Schema.optionalKey(
    Schema.Literals(["import", "export", "write", "read", "call", "comment", "type"]),
  ),
  symbolName: Schema.optionalKey(Schema.String),
  symbolKind: Schema.optionalKey(Schema.String),
  inTests: Schema.optionalKey(Schema.Boolean),
});
export type CodeLocation = typeof Location.Type;
export const SearchResults = Schema.Array(Location);
export const Inspection = Schema.Struct({
  name: Schema.String,
  signature: Schema.String,
  symbolKind: Schema.optionalKey(Schema.String),
  titleSignature: Schema.optionalKey(Schema.String),
  declarationPath: Schema.optionalKey(RepoPath),
  documentation: Schema.String,
  definition: Schema.NullOr(Location),
  references: SearchResults,
  vision: Schema.Array(
    Schema.Struct({
      line: PositiveInt,
      column: PositiveInt,
      count: NonNegativeInt,
      name: Schema.String,
      author: Schema.optionalKey(Schema.String),
    }),
  ),
  engine: Schema.Literals(["TypeScript", "Index"]),
});
export type Inspection = typeof Inspection.Type;
