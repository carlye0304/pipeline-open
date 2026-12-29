import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  READING_CHAIN_INVALID_PATH_PATTERN,
  READING_CHAIN_MAX_CHARS,
  READING_CHAIN_MAX_DEPTH,
  READING_CHAIN_MAX_LABEL_LENGTH,
  READING_CHAIN_MAX_STEPS,
  type ReadingChain,
  type ReadingChainKind,
  type ReadingChainSlice,
  type ReadingChainStep,
} from "@t3tools/contracts/pipelineReadingPath";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { restricted } from "./gitSource.ts";
import type { makeTargets } from "./targets.ts";

const MAX_REPORTED_ISSUES = 10;

export class ReadingChainValidationError extends Schema.TaggedError<ReadingChainValidationError>()(
  "ReadingChainValidationError",
  {
    issues: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    const shown = this.issues.slice(0, MAX_REPORTED_ISSUES);
    const omitted = this.issues.length - shown.length;
    const summary =
      omitted > 0 ? [...shown, `...and ${omitted} more issue${omitted === 1 ? "" : "s"}.`] : shown;
    return `Reading chain validation failed:\n- ${summary.join("\n- ")}`;
  }
}

export type ReadingChainBuildInput = {
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId | undefined;
  readonly kind: ReadingChainKind;
  readonly slices: ReadonlyArray<{
    readonly label?: string | null | undefined;
    readonly title: string;
    readonly steps: ReadonlyArray<{
      readonly symbol: string;
      readonly kind: string;
      readonly service?: string | null | undefined;
      readonly path: string;
      readonly line: number;
      readonly children?: ReadonlyArray<unknown> | null | undefined;
    }>;
  }>;
};

export interface ReadingChainBuildResult {
  readonly kind: ReadingChainKind;
  readonly sliceCount: number;
  readonly stepCount: number;
  readonly repositories: ReadonlyArray<string>;
  readonly markdownBlock: string;
  readonly instruction: string;
}

interface MountedRepo {
  readonly name: string;
  readonly cwd: string;
}

const READING_CHAIN_INSTRUCTION =
  "Include `markdownBlock` verbatim in your reply so Pipeline renders the interactive reading-chain card.";

const trimNonEmpty = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= READING_CHAIN_MAX_LABEL_LENGTH
    ? trimmed
    : undefined;
};

const normalizeRelativePath = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > READING_CHAIN_MAX_LABEL_LENGTH) return undefined;
  // Strip a benign leading "./" so models don't pay a retry when otherwise relative.
  const withoutDotPrefix =
    trimmed.startsWith("./") && !trimmed.startsWith("./.") ? trimmed.slice(2) : trimmed;
  if (
    withoutDotPrefix.length === 0 ||
    READING_CHAIN_INVALID_PATH_PATTERN.test(withoutDotPrefix) ||
    restricted(withoutDotPrefix)
  ) {
    return undefined;
  }
  return withoutDotPrefix;
};

const countLines = (text: string): number =>
  text.length === 0 ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length;

const formatStepLocation = (sliceLabel: string, indexPath: string, symbol?: string): string =>
  symbol ? `${sliceLabel} step ${indexPath} (${symbol})` : `${sliceLabel} step ${indexPath}`;

export const makeReadingChain = (targets: Effect.Success<typeof makeTargets>) => {
  const { source } = targets;

  return Effect.fn("ReadingPath.readingChain")(function* (input: ReadingChainBuildInput) {
    const mounted = yield* targets.mounted({
      projectId: input.projectId,
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    });
    const isPlainFolder = !Array.isArray(mounted);
    const repos: ReadonlyArray<MountedRepo> = isPlainFolder ? [mounted] : mounted;
    const isMultiRepo = repos.length > 1;
    const repoNames = repos.map((repo) => repo.name);

    const lineCountCache = new Map<string, number | null>();
    // Untraced: called inside `ReadingPath.readingChain`, which already owns the span.
    const fileLineCount = Effect.fnUntraced(function* (repo: MountedRepo, relativePath: string) {
      const cacheKey = `${repo.cwd}\0${relativePath}`;
      if (lineCountCache.has(cacheKey)) {
        return lineCountCache.get(cacheKey) ?? null;
      }
      const content = yield* source.worktreeFile(repo, relativePath);
      const count = content === null ? null : countLines(content);
      lineCountCache.set(cacheKey, count);
      return count;
    });

    const issues: Array<string> = [];
    let stepCount = 0;
    let stepLimitReported = false;

    const recordIssue = (issue: string) => {
      issues.push(issue);
    };

    // Untraced: called recursively inside `ReadingPath.readingChain`.
    const resolveStepFile = Effect.fnUntraced(function* (
      stepLocation: string,
      explicitService: string | undefined,
      parentService: string | undefined,
      cleanPath: string,
      line: number,
    ) {
      if (explicitService !== undefined) {
        const repo = repos.find(
          (candidate) => candidate.name === explicitService || candidate.cwd === explicitService,
        );
        if (repo === undefined) {
          recordIssue(
            `${stepLocation}: unknown service "${explicitService}". Mounted repositories: ${repoNames.join(", ")}.`,
          );
          return null;
        }
        let resolvedPath = cleanPath;
        let lineCount = yield* fileLineCount(repo, resolvedPath);
        if (lineCount === null && resolvedPath.startsWith(`${repo.name}/`)) {
          const stripped = resolvedPath.slice(repo.name.length + 1);
          if (stripped.length > 0 && !restricted(stripped)) {
            const strippedCount = yield* fileLineCount(repo, stripped);
            if (strippedCount !== null) {
              resolvedPath = stripped;
              lineCount = strippedCount;
            }
          }
        }
        if (lineCount === null) {
          recordIssue(
            `${stepLocation}: file "${cleanPath}" was not found or is restricted/binary in "${repo.name}".`,
          );
          return null;
        }
        if (line > lineCount) {
          recordIssue(
            `${stepLocation}: line ${line} is out of range for "${resolvedPath}" in "${repo.name}" (file has ${lineCount} lines).`,
          );
          return null;
        }
        return {
          path: resolvedPath,
          // Plain non-Git folders reject an explicit `service` in DiffWorkbench.workspace.
          service: isPlainFolder ? undefined : repo.name,
        };
      }

      if (!isMultiRepo) {
        const repo = repos[0]!;
        let resolvedPath = cleanPath;
        let lineCount = yield* fileLineCount(repo, resolvedPath);
        if (lineCount === null && resolvedPath.startsWith(`${repo.name}/`)) {
          const stripped = resolvedPath.slice(repo.name.length + 1);
          if (stripped.length > 0 && !restricted(stripped)) {
            const strippedCount = yield* fileLineCount(repo, stripped);
            if (strippedCount !== null) {
              resolvedPath = stripped;
              lineCount = strippedCount;
            }
          }
        }
        if (lineCount === null) {
          recordIssue(
            `${stepLocation}: file "${cleanPath}" was not found or is restricted/binary in "${repo.name}".`,
          );
          return null;
        }
        if (line > lineCount) {
          recordIssue(
            `${stepLocation}: line ${line} is out of range for "${resolvedPath}" in "${repo.name}" (file has ${lineCount} lines).`,
          );
          return null;
        }
        return { path: resolvedPath, service: undefined };
      }

      const prefixedRepo = repos.find((candidate) => cleanPath.startsWith(`${candidate.name}/`));
      if (prefixedRepo !== undefined) {
        const stripped = cleanPath.slice(prefixedRepo.name.length + 1);
        if (stripped.length > 0 && !restricted(stripped)) {
          const prefixedCount = yield* fileLineCount(prefixedRepo, stripped);
          if (prefixedCount !== null) {
            if (line > prefixedCount) {
              recordIssue(
                `${stepLocation}: line ${line} is out of range for "${stripped}" in "${prefixedRepo.name}" (file has ${prefixedCount} lines).`,
              );
              return null;
            }
            return { path: stripped, service: prefixedRepo.name };
          }
        }
      }

      const preferredRepo =
        parentService === undefined
          ? repos[0]!
          : (repos.find((candidate) => candidate.name === parentService) ?? repos[0]!);
      const preferredCount = yield* fileLineCount(preferredRepo, cleanPath);
      if (preferredCount !== null) {
        if (line > preferredCount) {
          recordIssue(
            `${stepLocation}: line ${line} is out of range for "${cleanPath}" in "${preferredRepo.name}" (file has ${preferredCount} lines).`,
          );
          return null;
        }
        return { path: cleanPath, service: preferredRepo.name };
      }

      const matches: Array<{ readonly repo: MountedRepo; readonly lineCount: number }> = [];
      for (const candidate of repos) {
        if (candidate === preferredRepo) continue;
        const candidateCount = yield* fileLineCount(candidate, cleanPath);
        if (candidateCount !== null) {
          matches.push({ repo: candidate, lineCount: candidateCount });
        }
      }
      if (matches.length === 1) {
        const match = matches[0]!;
        if (line > match.lineCount) {
          recordIssue(
            `${stepLocation}: line ${line} is out of range for "${cleanPath}" in "${match.repo.name}" (file has ${match.lineCount} lines).`,
          );
          return null;
        }
        return { path: cleanPath, service: match.repo.name };
      }
      if (matches.length > 1) {
        recordIssue(
          `${stepLocation}: "${cleanPath}" exists in multiple repositories (${matches.map((m) => m.repo.name).join(", ")}); specify "service".`,
        );
        return null;
      }
      recordIssue(
        `${stepLocation}: file "${cleanPath}" was not found or is restricted/binary in any mounted repository (${repoNames.join(", ")}).`,
      );
      return null;
    });

    // Untraced: recursive step validation within `ReadingPath.readingChain`.
    const validateStep = Effect.fnUntraced(function* (
      rawStep: unknown,
      depth: number,
      parentService: string | undefined,
      sliceLabel: string,
      indexPath: string,
    ): Effect.fn.Return<ReadingChainStep | null, Effect.Error<ReturnType<typeof fileLineCount>>> {
      stepCount += 1;
      if (stepCount > READING_CHAIN_MAX_STEPS) {
        if (!stepLimitReported) {
          stepLimitReported = true;
          recordIssue(`Reading chain exceeds the ${READING_CHAIN_MAX_STEPS}-step limit.`);
        }
        return null;
      }
      if (depth > READING_CHAIN_MAX_DEPTH) {
        recordIssue(
          `${formatStepLocation(sliceLabel, indexPath)}: nesting depth exceeds ${READING_CHAIN_MAX_DEPTH}.`,
        );
        return null;
      }
      if (!Predicate.isObject(rawStep) || Array.isArray(rawStep)) {
        recordIssue(`${formatStepLocation(sliceLabel, indexPath)}: step must be an object.`);
        return null;
      }

      const symbol = trimNonEmpty(rawStep.symbol);
      const stepLocation = formatStepLocation(sliceLabel, indexPath, symbol);
      if (symbol === undefined) {
        recordIssue(
          `${stepLocation}: "symbol" must be a non-empty string (<= ${READING_CHAIN_MAX_LABEL_LENGTH} chars).`,
        );
      }
      const kind = trimNonEmpty(rawStep.kind);
      if (kind === undefined) {
        recordIssue(
          `${stepLocation}: "kind" must be a non-empty string (<= ${READING_CHAIN_MAX_LABEL_LENGTH} chars).`,
        );
      }

      let explicitService: string | undefined;
      if (rawStep.service !== undefined && rawStep.service !== null) {
        if (typeof rawStep.service !== "string") {
          recordIssue(`${stepLocation}: "service" must be a string.`);
        } else if (rawStep.service.trim().length > 0) {
          explicitService = trimNonEmpty(rawStep.service);
          if (explicitService === undefined) {
            recordIssue(
              `${stepLocation}: "service" exceeds ${READING_CHAIN_MAX_LABEL_LENGTH} chars.`,
            );
          }
        }
      }

      const cleanPath = normalizeRelativePath(rawStep.path);
      if (cleanPath === undefined) {
        recordIssue(
          `${stepLocation}: "path" must be a valid repository-relative path without leading "/", "..", backslashes, or restricted files.`,
        );
      }

      const rawLine = rawStep.line;
      const validLine =
        typeof rawLine === "number" && Number.isSafeInteger(rawLine) && rawLine > 0
          ? rawLine
          : undefined;
      if (validLine === undefined) {
        recordIssue(`${stepLocation}: "line" must be a positive 1-based integer.`);
      }

      const rawChildren = rawStep.children;
      let childInputs: ReadonlyArray<unknown> = [];
      if (rawChildren !== undefined && rawChildren !== null) {
        if (!Array.isArray(rawChildren)) {
          recordIssue(`${stepLocation}: "children" must be an array of steps.`);
        } else {
          childInputs = rawChildren;
        }
      }

      const resolvedFile =
        cleanPath !== undefined && validLine !== undefined
          ? yield* resolveStepFile(
              stepLocation,
              explicitService,
              parentService,
              cleanPath,
              validLine,
            )
          : null;

      const childService = resolvedFile?.service ?? explicitService ?? parentService;
      const validatedChildren: Array<ReadingChainStep> = [];
      for (let childIndex = 0; childIndex < childInputs.length; childIndex += 1) {
        const child = yield* validateStep(
          childInputs[childIndex],
          depth + 1,
          childService,
          sliceLabel,
          `${indexPath}.${childIndex + 1}`,
        );
        if (child !== null) {
          validatedChildren.push(child);
        }
      }

      if (
        symbol === undefined ||
        kind === undefined ||
        validLine === undefined ||
        resolvedFile === null
      ) {
        return null;
      }

      return {
        symbol,
        kind,
        ...(resolvedFile.service === undefined ? {} : { service: resolvedFile.service }),
        path: resolvedFile.path,
        line: validLine,
        ...(validatedChildren.length === 0 ? {} : { children: validatedChildren }),
      };
    });

    if (input.slices.length === 0) {
      recordIssue("Provide at least one slice.");
    }

    const slices: Array<ReadingChainSlice> = [];
    for (let sliceIndex = 0; sliceIndex < input.slices.length; sliceIndex += 1) {
      const rawSlice = input.slices[sliceIndex]!;
      const sliceLabel = `Slice ${sliceIndex + 1}`;
      const title = trimNonEmpty(rawSlice.title);
      if (title === undefined) {
        recordIssue(
          `${sliceLabel}: "title" must be a non-empty string (<= ${READING_CHAIN_MAX_LABEL_LENGTH} chars).`,
        );
      }

      let label: string | undefined;
      if (rawSlice.label !== undefined && rawSlice.label !== null) {
        const trimmedLabel = rawSlice.label.trim();
        if (trimmedLabel.length > READING_CHAIN_MAX_LABEL_LENGTH) {
          recordIssue(`${sliceLabel}: "label" exceeds ${READING_CHAIN_MAX_LABEL_LENGTH} chars.`);
        } else if (trimmedLabel.length > 0) {
          label = trimmedLabel;
        }
      }

      if (rawSlice.steps.length === 0) {
        recordIssue(`${sliceLabel}: provide at least one step.`);
        continue;
      }

      const steps: Array<ReadingChainStep> = [];
      for (let stepIndex = 0; stepIndex < rawSlice.steps.length; stepIndex += 1) {
        const step = yield* validateStep(
          rawSlice.steps[stepIndex],
          0,
          undefined,
          sliceLabel,
          String(stepIndex + 1),
        );
        if (step !== null) {
          steps.push(step);
        }
      }

      if (title !== undefined && steps.length > 0) {
        slices.push({
          ...(label === undefined ? {} : { label }),
          title,
          steps,
        });
      }
    }

    if (issues.length > 0) {
      return yield* new ReadingChainValidationError({ issues });
    }

    const chain: ReadingChain = { kind: input.kind, slices };
    // oxlint-disable-next-line effecttsgo/global-json-in-effect -- validated reading-chain payload is plain JSON data.
    const serialized = JSON.stringify(chain);
    if (serialized.length > READING_CHAIN_MAX_CHARS) {
      return yield* new ReadingChainValidationError({
        issues: [
          `Serialized reading chain is ${serialized.length} chars, exceeding the ${READING_CHAIN_MAX_CHARS}-char limit. Reduce steps or shorten labels.`,
        ],
      });
    }

    return {
      kind: chain.kind,
      sliceCount: chain.slices.length,
      stepCount,
      repositories: repoNames,
      markdownBlock: `\`\`\`reading-chain\n${serialized}\n\`\`\``,
      instruction: READING_CHAIN_INSTRUCTION,
    } satisfies ReadingChainBuildResult;
  });
};
