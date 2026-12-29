import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  READING_CHAIN_MAX_LABEL_LENGTH,
  ReadingChainKind,
} from "@t3tools/contracts/pipelineReadingPath";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ReadingPath from "../../../pipeline/readingPath/service.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const NonEmptyLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(READING_CHAIN_MAX_LABEL_LENGTH),
);

const OptionalLabel = Schema.optional(
  Schema.NullOr(Schema.String.check(Schema.isMaxLength(READING_CHAIN_MAX_LABEL_LENGTH))),
);

const ReadingChainStepParameter = Schema.Struct({
  symbol: NonEmptyLabel.annotate({
    description: "Function, method, class, or symbol name.",
  }),
  kind: NonEmptyLabel.annotate({
    description: "Symbol kind, e.g. function, method, class, handler, hook, route.",
  }),
  service: OptionalLabel.annotate({
    description: "Mounted repository name (required only when ambiguous across multiple repos).",
  }),
  path: NonEmptyLabel.annotate({
    description: "Repository-relative file path.",
  }),
  line: PositiveInt.annotate({
    description: "1-based line number in the file.",
  }),
  children: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
  ).annotate({
    description:
      "Nested callee steps with the same {symbol, kind, service?, path, line, children?} shape.",
  }),
});

const ReadingChainSliceParameter = Schema.Struct({
  label: OptionalLabel.annotate({
    description: "Short slice tag, e.g. Slice A or Step 1.",
  }),
  title: NonEmptyLabel.annotate({
    description: "Slice heading describing this flow.",
  }),
  steps: Schema.Array(ReadingChainStepParameter).check(Schema.isMinLength(1)),
});

const ReadingChainTool = Tool.make("reading_chain", {
  description:
    "Validate a structured code reading chain (PR/branch review, feature walkthrough, or call-tree guide) against the thread's mounted checkout and return a verified `reading-chain` Markdown block for your reply. Every step's path and 1-based line number are checked against real files. Use kind `pr` for diffs or `feature` for existing source.",
  parameters: Schema.Struct({
    kind: ReadingChainKind.annotate({
      description: "`pr` for branch/PR diffs, `feature` for existing source walkthroughs.",
    }),
    slices: Schema.Array(ReadingChainSliceParameter).check(Schema.isMinLength(1)),
  }),
  success: Schema.Struct({
    kind: ReadingChainKind,
    sliceCount: Schema.Int,
    stepCount: Schema.Int,
    repositories: Schema.Array(Schema.String),
    markdownBlock: Schema.String,
    instruction: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ReadingPath.ReadingPathService,
  ],
})
  .annotate(Tool.Title, "Reading chain")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ReadingChainToolkit = Toolkit.make(ReadingChainTool);
