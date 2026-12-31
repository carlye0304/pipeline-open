import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  UsageLimitsReport,
  ProviderConsumeResetCreditInput,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshot,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import {
  type ServerProviderSlashCommand,
  type ServerProvider,
  isProviderAvailable,
} from "@t3tools/contracts/server";
import {
  type ServerSettings,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";

import * as DateTime from "effect/DateTime";

import { isMachineLocalUrlHost } from "./hostClassification.ts";

const MINUTE = 60_000;

// Seat-based Codex plans spend credits only after their plan windows. An empty
// credit balance is a hard limit only on plans without those windows.
export function planUsageWindows(
  driver: string | undefined,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
) {
  return driver === "codex" && windows.some(({ id }) => id === "primary" || id === "secondary")
    ? windows.filter(({ id }) => id !== "individual")
    : windows;
}

const SCOPED_WINDOW_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

export function claudeScopedWindowId(displayName: string): string {
  return `${SCOPED_WINDOW_PREFIX}${scopeToken(displayName)}`;
}

/** A model-scoped weekly allowance blocks only its own model; an unknown model is not blocked. */
export function windowLimitsModel(
  window: Pick<ServerProviderUsageWindow, "id">,
  model: string | null,
): boolean {
  if (!window.id.startsWith(SCOPED_WINDOW_PREFIX)) return true;
  return model !== null && scopeToken(model).includes(window.id.slice(SCOPED_WINDOW_PREFIX.length));
}

const POOL_STOP_WORDS = new Set([
  "a",
  "all",
  "allowance",
  "allowances",
  "an",
  "and",
  "api",
  "budget",
  "budgets",
  "console",
  "credit",
  "credits",
  "current",
  "day",
  "days",
  "extra",
  "five",
  "for",
  "hour",
  "hours",
  "in",
  "individual",
  "limit",
  "limits",
  "model",
  "models",
  "month",
  "monthly",
  "of",
  "on",
  "or",
  "other",
  "overall",
  "party",
  "plan",
  "pool",
  "quota",
  "quotas",
  "remaining",
  "rolling",
  "session",
  "seven",
  "shared",
  "spend",
  "subscription",
  "the",
  "third",
  "this",
  "to",
  "usage",
  "use",
  "week",
  "weekly",
  "window",
  "5h",
  "7d",
  "30d",
]);

const EFFORT_STOP_WORDS = new Set([
  "high",
  "medium",
  "low",
  "xhigh",
  "max",
  "minimal",
  "latest",
  "preview",
  "experimental",
]);

function stripModelSuffixes(model: string): string {
  return model
    .trim()
    .replace(/\[1m\]$/i, "")
    .replace(/\([^)]*\)$/, "")
    .trim();
}

function tokenizeIdentifier(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0);
}

function normalizePhrase(text: string): string {
  return tokenizeIdentifier(text).join(" ");
}

function meaningfulTokens(text: string, includeDefault = false): string[] {
  return tokenizeIdentifier(text).filter(
    (token) =>
      token.length >= 2 &&
      !/^\d+$/.test(token) &&
      !POOL_STOP_WORDS.has(token) &&
      !EFFORT_STOP_WORDS.has(token) &&
      (includeDefault || token !== "default"),
  );
}

interface ResolvedModelDescriptor {
  readonly raw: string;
  readonly slug: string;
  readonly stripped: string;
  readonly name: string | null;
  readonly shortName: string | null;
  readonly subProvider: string | null;
  readonly prefix: string | null;
  readonly aliases: readonly string[];
  readonly candidateIds: ReadonlySet<string>;
  readonly tokens: ReadonlySet<string>;
  readonly familyTokens: ReadonlySet<string>;
  readonly phrases: readonly string[];
}

function resolveModelDescriptor(
  models: ReadonlyArray<ServerProvider["models"][number]>,
  model: string,
): ResolvedModelDescriptor {
  const raw = model.trim();
  const stripped = stripModelSuffixes(raw);
  const rawLower = raw.toLowerCase();
  const strippedLower = stripped.toLowerCase();
  const entry = models.find((candidate) => {
    const slugLower = candidate.slug.toLowerCase();
    if (slugLower === rawLower || slugLower === strippedLower) return true;
    return (
      candidate.aliases?.some((alias) => {
        const aliasLower = alias.toLowerCase();
        return aliasLower === rawLower || aliasLower === strippedLower;
      }) ?? false
    );
  });
  const slug = entry?.slug ?? stripped;
  const normalizedSlug = stripModelSuffixes(slug);
  const slashIndex = normalizedSlug.indexOf("/");
  const prefix = slashIndex > 0 ? normalizedSlug.slice(0, slashIndex).toLowerCase() : null;
  const aliases = entry?.aliases ?? [];
  const candidateIds = new Set<string>(
    [raw, stripped, slug, normalizedSlug, ...aliases]
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  const tokenSources = [
    normalizedSlug,
    entry?.name ?? "",
    entry?.shortName ?? "",
    entry?.subProvider ?? "",
    ...aliases.filter((alias) => !alias.endsWith("-default")),
  ];
  const tokens = new Set<string>();
  const familyTokens = new Set<string>();
  for (const source of tokenSources) {
    const extracted = meaningfulTokens(source, true);
    for (const token of extracted) tokens.add(token);
    if (extracted[0]) familyTokens.add(extracted[0]);
  }
  if (prefix) {
    for (const token of meaningfulTokens(prefix, true)) familyTokens.add(token);
  }
  if (entry?.subProvider) {
    for (const token of meaningfulTokens(entry.subProvider, true)) familyTokens.add(token);
  }
  const phrases = [normalizedSlug, entry?.name ?? "", entry?.shortName ?? ""]
    .map(normalizePhrase)
    .filter((phrase) => phrase.length >= 3);
  return {
    raw,
    slug: normalizedSlug,
    stripped,
    name: entry?.name ?? null,
    shortName: entry?.shortName ?? null,
    subProvider: entry?.subProvider?.toLowerCase() ?? null,
    prefix,
    aliases,
    candidateIds,
    tokens,
    familyTokens,
    phrases,
  };
}

interface QuotaPoolGroup<W extends ServerProviderUsageWindow = ServerProviderUsageWindow> {
  readonly poolId: string;
  readonly poolLabel: string | null;
  readonly poolDescription: string | null;
  readonly windows: W[];
  readonly modelIds: ReadonlySet<string>;
  readonly providerIds: ReadonlySet<string>;
  readonly matchTokens: ReadonlySet<string>;
  readonly matchPhrases: readonly string[];
  readonly isDefaultPool: boolean;
  readonly isCatchAllPool: boolean;
}

function windowPoolMeta(
  driver: ServerProvider["driver"] | undefined,
  window: ServerProviderUsageWindow,
): {
  readonly poolId: string;
  readonly poolLabel: string | null;
  readonly poolDescription: string | null;
  readonly isDefaultPool: boolean;
  readonly isCatchAllPool: boolean;
} {
  if (driver === "cursor") {
    if (window.id === "autoPercentUsed") {
      return {
        poolId: "auto",
        poolLabel: window.poolLabel ?? "Cursor Models",
        poolDescription: window.poolDescription ?? "Grok, Composer, and Auto use this allowance.",
        isDefaultPool: false,
        isCatchAllPool: false,
      };
    }
    if (window.id === "apiPercentUsed") {
      return {
        poolId: "api",
        poolLabel: window.poolLabel ?? "Other Models",
        poolDescription:
          window.poolDescription ??
          "Usage allowance for third-party models such as Claude, GPT, and Gemini.",
        isDefaultPool: false,
        isCatchAllPool: true,
      };
    }
    return {
      poolId: window.poolId ?? "total",
      poolLabel: window.poolLabel ?? null,
      poolDescription: window.poolDescription ?? null,
      isDefaultPool: true,
      isCatchAllPool: false,
    };
  }
  if (driver === "antigravity") {
    const group = antigravityWindowGroup(window);
    const poolId = window.poolId?.trim().toLowerCase() || group.key;
    const inferredLabel =
      window.poolLabel?.trim() ||
      (poolId === "gemini"
        ? "Gemini"
        : poolId === "3p"
          ? "Claude and GPT"
          : window.label.replace(/\s+(?:session|weekly|monthly|quota|limit)$/i, "").trim() || null);
    const labelForCheck = `${poolId} ${inferredLabel ?? ""} ${window.poolDescription ?? ""}`;
    return {
      poolId,
      poolLabel: inferredLabel,
      poolDescription: window.poolDescription ?? null,
      isDefaultPool: poolId === "gemini" || poolId.startsWith("gemini-"),
      isCatchAllPool:
        poolId === "3p" ||
        poolId.startsWith("3p-") ||
        /\b(?:other|third[- ]party|3p)\b/i.test(labelForCheck),
    };
  }
  if (driver === "codex") {
    const colon = window.id.indexOf(":");
    const poolId =
      window.poolId?.trim().toLowerCase() ||
      (colon > 0 ? window.id.slice(0, colon).toLowerCase() : "codex");
    const isMain = poolId === "codex";
    return {
      poolId,
      poolLabel: window.poolLabel?.trim() || (isMain ? null : poolId),
      poolDescription: window.poolDescription ?? null,
      isDefaultPool: isMain,
      isCatchAllPool: false,
    };
  }
  if (driver === "opencode") {
    if (window.id.startsWith("go_") || window.poolId === "opencode-go") {
      return {
        poolId: "opencode-go",
        poolLabel: window.poolLabel ?? "OpenCode Go",
        poolDescription: window.poolDescription ?? null,
        isDefaultPool: false,
        isCatchAllPool: false,
      };
    }
  }
  if (window.poolId) {
    const poolId = window.poolId.trim().toLowerCase();
    const labelForCheck = `${poolId} ${window.poolLabel ?? ""} ${window.poolDescription ?? ""}`;
    return {
      poolId,
      poolLabel: window.poolLabel?.trim() || null,
      poolDescription: window.poolDescription ?? null,
      isDefaultPool: false,
      isCatchAllPool: /\b(?:other|third[- ]party|3p)\b/i.test(labelForCheck),
    };
  }
  return {
    poolId: "default",
    poolLabel: window.poolLabel?.trim() || null,
    poolDescription: window.poolDescription ?? null,
    isDefaultPool: true,
    isCatchAllPool: false,
  };
}

function buildQuotaPools<W extends ServerProviderUsageWindow>(
  driver: ServerProvider["driver"] | undefined,
  windows: readonly W[],
): QuotaPoolGroup<W>[] {
  const byPool = new Map<string, QuotaPoolGroup<W>>();
  for (const window of windows) {
    const meta = windowPoolMeta(driver, window);
    const existing = byPool.get(meta.poolId);
    const modelIds = new Set(existing?.modelIds ?? []);
    for (const id of window.modelIds ?? []) modelIds.add(id.toLowerCase());
    const providerIds = new Set(existing?.providerIds ?? []);
    for (const id of window.providerIds ?? []) providerIds.add(id.toLowerCase());
    const matchTokens = new Set(existing?.matchTokens ?? []);
    const tokenText = [meta.poolId, meta.poolLabel ?? "", meta.poolDescription ?? "", window.label];
    for (const text of tokenText) {
      for (const token of meaningfulTokens(text, driver === "cursor" && meta.poolId === "auto")) {
        matchTokens.add(token);
      }
    }
    if (driver === "cursor" && meta.poolId === "auto") {
      matchTokens.add("default");
      matchTokens.add("auto");
    }
    const matchPhrases = [
      ...(existing?.matchPhrases ?? []),
      ...[meta.poolLabel ?? "", meta.poolDescription ?? ""]
        .map(normalizePhrase)
        .filter((phrase) => phrase.length >= 3),
    ];
    byPool.set(meta.poolId, {
      poolId: meta.poolId,
      poolLabel: existing?.poolLabel ?? meta.poolLabel,
      poolDescription: existing?.poolDescription ?? meta.poolDescription,
      windows: existing ? [...existing.windows, window] : [window],
      modelIds,
      providerIds,
      matchTokens,
      matchPhrases: [...new Set(matchPhrases)],
      isDefaultPool: (existing?.isDefaultPool ?? false) || meta.isDefaultPool,
      isCatchAllPool: (existing?.isCatchAllPool ?? false) || meta.isCatchAllPool,
    });
  }
  return [...byPool.values()];
}

function scorePoolForModel(pool: QuotaPoolGroup, descriptor: ResolvedModelDescriptor): number {
  for (const id of descriptor.candidateIds) {
    if (pool.modelIds.has(id)) return 1000;
  }
  if (
    (descriptor.prefix && pool.providerIds.has(descriptor.prefix)) ||
    (descriptor.subProvider && pool.providerIds.has(descriptor.subProvider))
  ) {
    return 800;
  }
  let bestPhrase = 0;
  for (const modelPhrase of descriptor.phrases) {
    for (const poolPhrase of pool.matchPhrases) {
      if (poolPhrase.includes(modelPhrase) || modelPhrase.includes(poolPhrase)) {
        bestPhrase = Math.max(bestPhrase, Math.min(modelPhrase.length, poolPhrase.length));
      }
    }
  }
  if (bestPhrase >= 4) return 600 + bestPhrase;

  let tokenScore = 0;
  for (const token of descriptor.tokens) {
    if (!pool.matchTokens.has(token)) continue;
    tokenScore += descriptor.familyTokens.has(token) ? 100 : 25;
  }
  if (tokenScore > 0) return 400 + tokenScore;
  return 0;
}

function inferPoolFromSiblingModels<W extends ServerProviderUsageWindow>(
  pools: readonly QuotaPoolGroup<W>[],
  models: ReadonlyArray<ServerProvider["models"][number]>,
  descriptor: ResolvedModelDescriptor,
): QuotaPoolGroup<W> | null {
  if (models.length === 0 || descriptor.tokens.size === 0) return null;
  const poolBySiblingToken = new Map<string, Set<string>>();
  for (const entry of models) {
    const sibling = resolveModelDescriptor(models, entry.slug);
    if (sibling.slug === descriptor.slug) continue;
    let bestScore = 0;
    let bestPool: QuotaPoolGroup<W> | null = null;
    let tied = false;
    for (const pool of pools) {
      const score = scorePoolForModel(pool, sibling);
      if (score > bestScore) {
        bestScore = score;
        bestPool = pool;
        tied = false;
      } else if (score > 0 && score === bestScore) {
        tied = true;
      }
    }
    if (!bestPool || tied || bestScore < 400) continue;
    for (const token of sibling.tokens) {
      const assigned = poolBySiblingToken.get(token) ?? new Set<string>();
      assigned.add(bestPool.poolId);
      poolBySiblingToken.set(token, assigned);
    }
  }
  const votes = new Map<string, number>();
  for (const token of descriptor.tokens) {
    const assigned = poolBySiblingToken.get(token);
    if (assigned?.size === 1) {
      const [poolId] = assigned;
      if (poolId) votes.set(poolId, (votes.get(poolId) ?? 0) + 1);
    }
  }
  let bestPoolId: string | null = null;
  let bestVotes = 0;
  let tied = false;
  for (const [poolId, count] of votes) {
    if (count > bestVotes) {
      bestVotes = count;
      bestPoolId = poolId;
      tied = false;
    } else if (count === bestVotes) {
      tied = true;
    }
  }
  if (!bestPoolId || tied) return null;
  return pools.find((pool) => pool.poolId === bestPoolId) ?? null;
}

export interface ModelUsageWindowsSelection<
  W extends ServerProviderUsageWindow = ServerProviderUsageWindow,
> {
  readonly windows: readonly W[];
  readonly extraWindows: readonly W[];
  readonly poolId: string | null;
  readonly poolLabel: string | null;
  readonly hasMultiplePools: boolean;
}

function claudeWindowMatchesModel(
  window: Pick<ServerProviderUsageWindow, "id" | "label" | "modelIds">,
  descriptor: ResolvedModelDescriptor | null,
): boolean {
  if (!window.id.startsWith(SCOPED_WINDOW_PREFIX)) return true;
  if (descriptor === null) return false;
  if (window.modelIds?.some((id) => descriptor.candidateIds.has(id.toLowerCase()))) return true;
  const scope = window.id.slice(SCOPED_WINDOW_PREFIX.length);
  if (
    scopeToken(descriptor.slug).includes(scope) ||
    scopeToken(descriptor.raw).includes(scope) ||
    (descriptor.name !== null && scopeToken(descriptor.name).includes(scope)) ||
    descriptor.aliases.some((alias) => scopeToken(alias).includes(scope))
  ) {
    return true;
  }
  const labelTokens = meaningfulTokens(window.label);
  return labelTokens.length > 0 && labelTokens.every((token) => descriptor.tokens.has(token));
}

function openCodeWindowMatchesModel(
  window: Pick<ServerProviderUsageWindow, "id" | "modelIds" | "providerIds" | "poolId">,
  descriptor: ResolvedModelDescriptor | null,
): boolean {
  const isGoWindow = window.id.startsWith("go_") || window.poolId === "opencode-go";
  if (descriptor === null) return true;
  const isGoModel = descriptor.prefix === "opencode-go";
  if (isGoWindow) return isGoModel;
  if (window.modelIds !== undefined) {
    return window.modelIds.some((id) => descriptor.candidateIds.has(id.toLowerCase()));
  }
  if (window.providerIds !== undefined) {
    return (
      descriptor.prefix !== null &&
      window.providerIds.some((id) => id.toLowerCase() === descriptor.prefix)
    );
  }
  return !isGoModel;
}

/**
 * Selects the quota pool windows that govern `model` without hardcoding model slugs.
 * Uses explicit `modelIds`/`providerIds`, upstream pool metadata (`poolId`/`poolLabel`/`poolDescription`),
 * dynamic token/sibling matching against the provider's discovered model catalog, and catch-all/default fallbacks.
 */
export function selectUsageWindowsForModel<W extends ServerProviderUsageWindow>(input: {
  readonly driver: ServerProvider["driver"] | undefined;
  readonly windows: readonly W[];
  readonly models?: ReadonlyArray<ServerProvider["models"][number]> | undefined;
  readonly model: string | null;
}): ModelUsageWindowsSelection<W> {
  const { driver, model } = input;
  const ordered = sortUsageWindows(driver, input.windows);
  const models = input.models ?? [];
  const descriptor = model && model.trim() ? resolveModelDescriptor(models, model) : null;

  // Separate extra/overage windows from primary plan windows.
  const hasCodexPlan =
    driver === "codex" && ordered.some(({ id }) => id === "primary" || id === "secondary");
  const hasClaudePlan =
    driver === "claudeAgent" && ordered.some(({ id }) => id === "five_hour" || id === "seven_day");
  const hasCursorSplit =
    driver === "cursor" &&
    ordered.some(({ id }) => id === "autoPercentUsed") &&
    ordered.some(({ id }) => id === "apiPercentUsed");

  const primary: W[] = [];
  const extraWindows: W[] = [];
  for (const window of ordered) {
    if (hasCodexPlan && window.id === "individual") {
      extraWindows.push(window);
      continue;
    }
    if (hasClaudePlan && window.id === "monthly_spend") {
      extraWindows.push(window);
      continue;
    }
    if (hasCursorSplit && window.id === "totalPercentUsed") {
      continue;
    }
    primary.push(window);
  }

  if (primary.length === 0) {
    return {
      windows: extraWindows,
      extraWindows: [],
      poolId: null,
      poolLabel: null,
      hasMultiplePools: false,
    };
  }

  if (driver === "claudeAgent") {
    const scoped = primary.filter((window) => window.id.startsWith(SCOPED_WINDOW_PREFIX));
    const matched = primary.filter((window) => claudeWindowMatchesModel(window, descriptor));
    const matchedScoped = matched.filter((window) => window.id.startsWith(SCOPED_WINDOW_PREFIX));
    return {
      windows: matched.length > 0 ? matched : primary,
      extraWindows,
      poolId: matchedScoped[0]?.id ?? null,
      poolLabel: matchedScoped[0]?.label ?? null,
      hasMultiplePools: scoped.length > 0,
    };
  }

  if (driver === "opencode") {
    const hasGo = primary.some(
      (window) => window.id.startsWith("go_") || window.poolId === "opencode-go",
    );
    const hasBudgets = primary.some(
      (window) => !window.id.startsWith("go_") && window.poolId !== "opencode-go",
    );
    const matched = primary.filter((window) => openCodeWindowMatchesModel(window, descriptor));
    const isGo =
      matched.length > 0 &&
      matched.every((w) => w.id.startsWith("go_") || w.poolId === "opencode-go");
    return {
      windows: matched,
      extraWindows,
      poolId: isGo ? "opencode-go" : (matched[0]?.poolId ?? null),
      poolLabel: isGo ? "OpenCode Go" : (matched[0]?.poolLabel ?? null),
      hasMultiplePools:
        (hasGo && hasBudgets) || primary.filter((w) => w.modelIds?.length).length > 1,
    };
  }

  const pools = buildQuotaPools(driver, primary);
  if (pools.length <= 1) {
    const only = pools[0];
    if (!only) {
      return {
        windows: primary,
        extraWindows,
        poolId: null,
        poolLabel: null,
        hasMultiplePools: false,
      };
    }
    if (descriptor !== null) {
      const hasExplicitScope = only.modelIds.size > 0 || only.providerIds.size > 0;
      const explicitMatch = hasExplicitScope && scorePoolForModel(only, descriptor) >= 800;
      if (hasExplicitScope && !explicitMatch) {
        return {
          windows: [],
          extraWindows,
          poolId: null,
          poolLabel: null,
          hasMultiplePools: false,
        };
      }
      if (driver === "antigravity" && (only.poolId === "3p" || only.poolId === "gemini")) {
        const isGeminiModel = descriptor.tokens.has("gemini");
        if (
          (only.poolId === "3p" && isGeminiModel) ||
          (only.poolId === "gemini" && !isGeminiModel && scorePoolForModel(only, descriptor) === 0)
        ) {
          return {
            windows: [],
            extraWindows,
            poolId: null,
            poolLabel: null,
            hasMultiplePools: false,
          };
        }
      }
      if (driver === "cursor" && (only.poolId === "auto" || only.poolId === "api")) {
        const matchesAuto = scorePoolForModel(only, descriptor) >= 400;
        if (only.poolId === "auto" && !matchesAuto) {
          return {
            windows: [],
            extraWindows,
            poolId: null,
            poolLabel: null,
            hasMultiplePools: false,
          };
        }
      }
      if (driver === "codex" && !only.isDefaultPool && scorePoolForModel(only, descriptor) < 400) {
        return {
          windows: [],
          extraWindows,
          poolId: null,
          poolLabel: null,
          hasMultiplePools: false,
        };
      }
    }
    return {
      windows: only.windows,
      extraWindows,
      poolId: only.poolId !== "default" ? only.poolId : null,
      poolLabel: only.poolLabel,
      hasMultiplePools: false,
    };
  }

  if (descriptor === null) {
    const defaultPool = pools.find((pool) => pool.isDefaultPool) ?? pools[0]!;
    return {
      windows: defaultPool.windows,
      extraWindows,
      poolId: defaultPool.poolId,
      poolLabel: defaultPool.poolLabel,
      hasMultiplePools: true,
    };
  }

  let bestScore = 0;
  let bestPool: QuotaPoolGroup<W> | null = null;
  for (const pool of pools) {
    const score = scorePoolForModel(pool, descriptor);
    if (score > bestScore) {
      bestScore = score;
      bestPool = pool;
    }
  }
  if (!bestPool) {
    bestPool = inferPoolFromSiblingModels(pools, models, descriptor);
  }
  if (!bestPool) {
    // When a provider has a catch-all third-party pool (e.g. Antigravity 3P or Cursor Other Models)
    // alongside specific pools, an unrecognized model belongs to the catch-all pool; for Codex,
    // unrecognized models belong to the default "codex" pool.
    bestPool =
      (driver === "codex"
        ? pools.find((pool) => pool.isDefaultPool)
        : pools.find((pool) => pool.isCatchAllPool)) ??
      pools.find((pool) => pool.isDefaultPool) ??
      pools[0]!;
  }
  return {
    windows: bestPool.windows,
    extraWindows,
    poolId: bestPool.poolId,
    poolLabel: bestPool.poolLabel,
    hasMultiplePools: true,
  };
}

export function exhaustedUsageWindow(
  provider: ServerProvider | undefined,
  now: number,
  model?: string | null,
) {
  const windows = planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? []);
  // Claude's monthly spend cap covers extra usage when the account has plan windows.
  const hasClaudePlanWindows =
    provider?.driver === "claudeAgent" &&
    windows.some((window) => window.id === "five_hour" || window.id === "seven_day");
  const isActiveExhausted = (window: ServerProviderUsageWindow) =>
    !(hasClaudePlanWindows && window.id === "monthly_spend") &&
    window.overageAllowed !== true &&
    (window.usedPercent ?? 0) >= 100 &&
    (!window.resetsAt ||
      !Number.isFinite(Date.parse(window.resetsAt)) ||
      Date.parse(window.resetsAt) > now);
  const exhausted = windows.filter(
    (window) =>
      isActiveExhausted(window) &&
      (model == null || window.modelIds === undefined || window.modelIds.includes(model)) &&
      (model == null ||
        window.providerIds === undefined ||
        window.providerIds.includes(model.split("/")[0] ?? "")),
  );
  if (model === undefined) return exhausted[0];
  // A null model asks when the first usable pool reopens for the account.
  // Within a pool, every exhausted window must reset before it is usable.
  if (model === null) {
    const limits = exhausted
      .filter((window) => !window.modelIds && !window.providerIds)
      .sort((a, b) => (Date.parse(b.resetsAt ?? "") || 0) - (Date.parse(a.resetsAt ?? "") || 0));
    switch (provider?.driver) {
      case "claudeAgent": {
        // Extra spend is a fallback when the subscription includes rolling allowances.
        const rolling = windows.some(({ id }) => id === "five_hour" || id === "seven_day");
        return limits.find(
          ({ id }) => !id.startsWith("seven_day_") && !(rolling && id === "monthly_spend"),
        );
      }
      case "cursor":
        if (
          !windows.some(({ id }) => id === "apiPercentUsed") ||
          !windows.some(({ id }) => id === "autoPercentUsed")
        )
          return limits.find(({ id }) => id === "totalPercentUsed");
        return limits.filter(({ id }) => id === "apiPercentUsed" || id === "autoPercentUsed")[1];
      case "antigravity": {
        const allPoolIds = new Set(
          windows.map((window) => windowPoolMeta(provider.driver, window).poolId),
        );
        const requiredPools = Math.max(1, allPoolIds.size);
        const pools = new Set<string>();
        return limits.find((window) => {
          const pool = windowPoolMeta(provider.driver, window).poolId;
          pools.add(pool);
          return pools.size === requiredPools;
        });
      }
      case "codex":
        return limits.find((window) => windowPoolMeta(provider.driver, window).isDefaultPool);
      default:
        return limits[0];
    }
  }
  switch (provider?.driver) {
    case "claudeAgent": {
      const selected = selectUsageWindowsForModel({
        driver: provider.driver,
        windows,
        models: provider.models,
        model,
      });
      return selected.windows.find(isActiveExhausted);
    }
    case "cursor": {
      const api = exhausted.find((window) => window.id === "apiPercentUsed");
      const auto = exhausted.find((window) => window.id === "autoPercentUsed");
      const total =
        !windows.some(({ id }) => id === "apiPercentUsed") ||
        !windows.some(({ id }) => id === "autoPercentUsed")
          ? exhausted.find((window) => window.id === "totalPercentUsed")
          : undefined;
      if (total) return total;
      const selected = selectUsageWindowsForModel({
        driver: provider.driver,
        windows,
        models: provider.models,
        model,
      });
      return selected.poolId === "auto" ? auto && api : api;
    }
    case "antigravity":
    case "codex": {
      const selected = selectUsageWindowsForModel({
        driver: provider.driver,
        windows,
        models: provider.models,
        model,
      });
      return selected.windows.find(isActiveExhausted);
    }
    case "opencode": {
      const selected = selectUsageWindowsForModel({
        driver: provider.driver,
        windows,
        models: provider.models,
        model,
      });
      return selected.windows.find(isActiveExhausted);
    }
    default:
      return exhausted[0];
  }
}

export function resolveNewThreadModelSelection(input: {
  readonly defaultSelection: ModelSelection | null;
  readonly explicitSelection?: ModelSelection | null;
  readonly fallbackSelection: ModelSelection | null;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings;
  readonly projectId?: ProjectId | null;
}) {
  const selection = input.explicitSelection ?? input.defaultSelection;
  const unchanged = { selection, fallback: null };
  if (input.explicitSelection || !selection || !input.fallbackSelection) return unchanged;
  const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
  const window = exhaustedUsageWindow(provider, input.now, selection.model);
  const fallback = input.providers.find(
    (entry) => entry.instanceId === input.fallbackSelection?.instanceId,
  );
  if (
    !provider ||
    !window ||
    !fallback?.enabled ||
    !fallback.installed ||
    fallback.auth.status === "unauthenticated" ||
    !isProviderAvailable(fallback) ||
    exhaustedUsageWindow(fallback, input.now, input.fallbackSelection.model) ||
    (input.settings &&
      !resolveProjectProviderInstanceEnabled(
        input.settings,
        input.projectId ?? null,
        fallback.instanceId,
      ))
  )
    return unchanged;
  return {
    selection: input.fallbackSelection,
    fallback: { provider, resetsAt: window.resetsAt ?? null },
  };
}

export const CHATGPT_USAGE_URL = "https://chatgpt.com/#settings/Usage";
export const CHATGPT_USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";
/** A ChatGPT Business admin caps plan use in other apps; only the admin can raise it. */
export const CHATGPT_WORKSPACE_USAGE_LIMIT_CODE =
  "subscription_sharing_workplace_individual_usage_limit_exceeded";
/** OpenAI's partner guidelines fix this wording; the user sends it to their admin themselves. */
export const CHATGPT_WORKSPACE_ADMIN_REQUEST =
  "I've reached the limit for using my ChatGPT plan in Pipeline. Could you increase our workspace's usage limits so I can continue?\n\nGo to admin.openai.com → Workspace → Usage limits. Thank you!";

export function usesChatGptSharing(provider: ServerProvider | null | undefined): boolean {
  return provider?.auth.status === "authenticated" && provider.auth.subscriptionSharing === true;
}

export const CURSOR_USAGE_WINDOWS = [
  {
    id: "totalPercentUsed",
    label: "Overall",
    description: "All usage on your plan this billing cycle.",
  },
  {
    id: "autoPercentUsed",
    label: "Cursor Models",
    description: "Grok, Composer, and Auto use this allowance.",
  },
  {
    id: "apiPercentUsed",
    label: "Other Models",
    description: "Usage allowance for third-party models such as Claude, GPT, and Gemini.",
  },
] as const;

export function cursorUsageWindowDetails(id: string, pool: LimitPool) {
  const details = CURSOR_USAGE_WINDOWS.find((window) => window.id === id);
  return details &&
    ((pool.windows.length === 1 && id === "totalPercentUsed") || hasDuplicateCursorTotal(pool))
    ? { ...details, label: null, description: undefined }
    : details;
}

function cursorUsageWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

function providersWithLimits(providers: readonly ServerProvider[]): readonly ServerProvider[] {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.usageLimits !== undefined,
  );
}

export type LimitPresentations = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly target: { readonly label: string } };
    readonly serverConfig: {
      readonly providers: readonly ServerProvider[];
      readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
    } | null;
  }
>;

export function collectExternalUsageLinks(
  presentations: LimitPresentations,
  accountLabel = (provider: string, environment: string) => `${provider} on ${environment}`,
) {
  const links = new Map<
    string,
    {
      readonly label: string;
      readonly url: string;
      readonly driver: ServerProvider["driver"];
      readonly message: string | undefined;
      readonly accounts: readonly string[];
    }
  >();
  for (const presentation of presentations.values()) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const external = provider.usageLimits?.externalUsage;
      if (external && provider.auth.status !== "unauthenticated") {
        const account = accountLabel(
          provider.displayName ?? provider.instanceId,
          presentation.entry.target.label,
        );
        const key = `${provider.driver}\0${external.url}`;
        const existing = links.get(key);
        links.set(key, {
          ...external,
          driver: provider.driver,
          message: existing?.message ?? provider.usageLimits?.unavailable?.message,
          accounts: [...new Set([...(existing?.accounts ?? []), account])],
        });
      }
    }
  }
  return [...links.values()];
}

function accountKey(
  driver: ServerProvider["driver"],
  email: string | undefined,
  limits?: ServerProviderUsageLimits,
): string | null {
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) return `${driver}:${normalizedEmail}`;
  return limits?.credentialFingerprint
    ? `${driver}:credential:${limits.credentialFingerprint}`
    : null;
}

interface AccountReport {
  readonly driver: ServerProvider["driver"];
  readonly email?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
}

const nativeReport = (provider: ServerProvider): AccountReport => ({
  driver: provider.driver,
  email: provider.auth.email,
  workspaceId: provider.auth.workspaceId,
  usageLimits: provider.usageLimits,
});

// Include every enabled login, even unreadable workspaces.
function accountKeyResolver(reports: Iterable<AccountReport>) {
  const workspaces = new Map<string, Set<string>>();
  for (const report of reports) {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (key && report.workspaceId) {
      workspaces.set(key, (workspaces.get(key) ?? new Set()).add(report.workspaceId));
    }
  }
  return (report: AccountReport): string | null => {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (!key) return null;
    if (report.workspaceId) return `${key}:${report.workspaceId}`;
    const known = workspaces.get(key);
    if (!known) return key;
    return known.size === 1 ? `${key}:${[...known][0]}` : null;
  };
}

const hubAccountName = (account: { readonly id: string }) => account.id.replace(/\.json$/i, "");

function limitAccountKeyResolver(presentations: LimitPresentations) {
  return accountKeyResolver(
    [...presentations.values()].flatMap((presentation) => [
      ...(presentation.serverConfig?.providers ?? [])
        .filter((provider) => provider.enabled)
        .map(nativeReport),
      ...(presentation.serverConfig?.usageLimitSources ?? []).flatMap((source) => source.accounts),
    ]),
  );
}

const nativeRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  provider: ServerProvider,
) => resolveKey(nativeReport(provider)) ?? `${environmentId}:${provider.instanceId}`;

const hubRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  source: UsageLimitSourceSnapshot,
  account: UsageLimitSourceAccount,
) =>
  resolveKey(account) ??
  `${hubIdentity(environmentId, source)}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;

// Source ids are environment-local, so only a remote endpoint names the same hub across environments.
function hubIdentity(environmentId: EnvironmentId, source: UsageLimitSourceSnapshot): string {
  // The server supplies canonical endpoints; native URL polyfills can misparse IPv6 hosts.
  const endpoint = source.endpoint;
  const host = endpoint?.match(/^https?:\/\/(\[[\da-f:.]+\]|[^:/?#@]+)(?::\d+)?(?:\/|$)/)?.[1];
  return endpoint && host && !isMachineLocalUrlHost(host)
    ? endpoint
    : `${environmentId}:${source.id}`;
}

export interface LimitAccount {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | null;
  /** The instance `displayName` came from; merged reports can span several. Absent for hub names. */
  readonly namedBy?:
    | { readonly environmentId: EnvironmentId; readonly instanceId: ProviderInstanceId }
    | undefined;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly sourceLabel: string | null;
  readonly redeem: {
    readonly environmentId: EnvironmentId;
    readonly input: ProviderConsumeResetCreditInput;
  } | null;
  readonly limits: ServerProviderUsageLimits;
}

export function collectHttpQuotaSources(presentations: Parameters<typeof collectLimitAccounts>[0]) {
  const sources = new Map<
    string,
    { source: UsageLimitSourceSnapshot; environmentLabels: Set<string> }
  >();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.kind !== "http" || !source.quotaAccounts?.length) continue;
      const key = hubIdentity(environmentId, source);
      const seen = sources.get(key);
      const environmentLabels = seen?.environmentLabels ?? new Set<string>();
      environmentLabels.add(presentation.entry.target.label);
      const freshest =
        seen && Date.parse(seen.source.checkedAt) >= Date.parse(source.checkedAt)
          ? seen.source
          : source;
      sources.set(key, { source: freshest, environmentLabels });
    }
  }
  return [...sources].map(([key, { source, environmentLabels }]) => ({
    ...source,
    key,
    label:
      presentations.size > 1 && environmentLabels.size === 1
        ? `${[...environmentLabels][0]} · ${source.label}`
        : source.label,
  }));
}

export function collectLimitAccounts(presentations: LimitPresentations): readonly LimitAccount[] {
  const accounts = new Map<string, LimitAccount>();
  const creditSources = new Map<string, LimitAccount>();
  const hubRedeems = new Map<string, LimitAccount>();
  const planSources = new Map<string, LimitAccount>();
  const merge = (key: string, next: LimitAccount) => {
    // Prefer hub redemption to clear its routing cooldown too; displayed balance still follows the freshest read.
    const previousHub = hubRedeems.get(key);
    if (
      next.redeem &&
      "sourceId" in next.redeem.input &&
      (!previousHub || Date.parse(next.limits.checkedAt) > Date.parse(previousHub.limits.checkedAt))
    ) {
      hubRedeems.set(key, next);
    }
    const previousCredit = creditSources.get(key);
    if (
      next.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(next.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
    ) {
      creditSources.set(key, next);
    }
    const previousPlan = planSources.get(key);
    if (
      next.plan &&
      (!previousPlan ||
        Date.parse(next.limits.checkedAt) > Date.parse(previousPlan.limits.checkedAt))
    ) {
      planSources.set(key, next);
    }
    const previous = accounts.get(key);
    if (!previous) {
      accounts.set(key, next);
      return;
    }
    const fresher = Date.parse(next.limits.checkedAt) > Date.parse(previous.limits.checkedAt);
    const environments = [
      ...previous.environments,
      ...next.environments.filter(
        (candidate) =>
          !previous.environments.some((seen) => seen.environmentId === candidate.environmentId),
      ),
    ];
    const winner = fresher ? next : previous;
    const creditSource = creditSources.get(key);
    // A hub e-mail names the account better than the driver's default instance name.
    const hubEmail = [previous, next].some(
      (account) => account.environments.length === 0 && account.email,
    );
    const isDriverName = (name: string | null) =>
      name?.toLowerCase() === PROVIDER_DISPLAY_NAMES[previous.driver]?.toLowerCase();
    const { displayName, namedBy } =
      [previous, next].find(
        (account) => account.displayName && !isDriverName(account.displayName),
      ) ?? (previous.displayName === null ? next : previous);
    accounts.set(key, {
      ...previous,
      displayName: hubEmail && isDriverName(displayName) ? null : displayName,
      namedBy,
      plan: planSources.get(key)?.plan ?? previous.plan ?? next.plan,
      accentColor: previous.accentColor ?? next.accentColor,
      environments,
      sourceLabel: environments.length > 0 ? null : (previous.sourceLabel ?? next.sourceLabel),
      redeem:
        hubRedeems.get(key)?.redeem ??
        (creditSource ? creditSource.redeem : (winner.redeem ?? previous.redeem ?? next.redeem)),
      limits: {
        ...winner.limits,
        ...(creditSource?.limits.resetCredits
          ? { resetCredits: creditSource.limits.resetCredits }
          : { resetCredits: undefined }),
      },
    });
  };
  const resolveKey = limitAccountKeyResolver(presentations);
  for (const [environmentId, presentation] of presentations) {
    const label = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (!provider.usageLimits || limitsNotice(provider.usageLimits) !== null) continue;
      merge(nativeRowKey(resolveKey, environmentId, provider), {
        key: `${environmentId}:${provider.instanceId}`,
        driver: provider.driver,
        displayName: provider.displayName?.trim() || null,
        namedBy: { environmentId, instanceId: provider.instanceId },
        email: provider.auth.email,
        plan: provider.auth.label,
        accentColor: provider.accentColor,
        environments: [{ environmentId, label }],
        sourceLabel: null,
        redeem: { environmentId, input: { instanceId: provider.instanceId } },
        limits: provider.usageLimits,
      });
    }
  }
  const labelEnvironment = presentations.size > 1;
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      const sourceLabel = labelEnvironment
        ? `${presentation.entry.target.label} · ${source.label}`
        : source.label;
      for (const account of source.accounts) {
        if (limitsNotice(account.usageLimits) !== null) continue;
        const resolved = resolveKey(account);
        // A resolved account already has an identity; its public key must stay distinct from others'.
        const hub = resolved ? `${environmentId}:${source.id}` : hubIdentity(environmentId, source);
        const key = `${hub}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
        merge(hubRowKey(resolveKey, environmentId, source, account), {
          key,
          driver: account.driver,
          displayName: account.email ? null : hubAccountName(account),
          email: account.email,
          plan: account.plan,
          accentColor: undefined,
          environments: [],
          sourceLabel,
          redeem: account.usageLimits.resetCredits?.nextCreditId
            ? {
                environmentId,
                input: {
                  sourceId: source.id,
                  accountId: account.id,
                  creditId: account.usageLimits.resetCredits.nextCreditId,
                },
              }
            : null,
          limits: account.usageLimits,
        });
      }
    }
  }
  return [...accounts.values()];
}

/** Hub accounts whose read failed and that no other report shows as a row, with their names. */
export function unshownFailedHubAccounts(
  presentations: LimitPresentations,
): ReadonlyMap<UsageLimitSourceAccount, string> {
  const resolveKey = limitAccountKeyResolver(presentations);
  const shownRows = new Set<string>();
  for (const [environmentId, presentation] of presentations) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (provider.usageLimits && limitsNotice(provider.usageLimits) === null) {
        shownRows.add(nativeRowKey(resolveKey, environmentId, provider));
      }
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (limitsNotice(account.usageLimits) === null) {
          shownRows.add(hubRowKey(resolveKey, environmentId, source, account));
        }
      }
    }
  }
  const failed = new Map<UsageLimitSourceAccount, string>();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (account.usageLimits.unavailable?.reason !== "probeFailed") continue;
        const row = hubRowKey(resolveKey, environmentId, source, account);
        if (shownRows.has(row)) continue;
        shownRows.add(row);
        failed.set(account, account.email ?? hubAccountName(account));
      }
    }
  }
  return failed;
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: ServerProviderUsageWindow;
  readonly refillPercent: number;
}

export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly members: readonly LimitPoolMember[];
  readonly columns: ReadonlyArray<
    LimitPoolMember | { readonly account: LimitAccount; readonly window: null }
  >;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  readonly paceRemainingPercent: number | null;
  readonly resets: ReadonlyArray<{
    readonly member: LimitPoolMember;
    readonly at: number;
    readonly restoresPercent: number;
  }>;
}

export interface LimitPool {
  readonly driver: ServerProvider["driver"];
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

function hasDuplicateCursorTotal(pool: LimitPool): boolean {
  if (pool.windows.length !== 2) return false;
  const total = pool.windows.find((window) => window.id === "totalPercentUsed");
  const auto = pool.windows.find((window) => window.id === "autoPercentUsed");
  return (
    total !== undefined &&
    auto !== undefined &&
    total.members.length === auto.members.length &&
    total.members.every(({ account, window }) =>
      account.limits.windows.some(
        (candidate) =>
          candidate.id === auto.id &&
          candidate.kind === auto.kind &&
          candidate.usedPercent === window.usedPercent &&
          candidate.resetsAt === window.resetsAt,
      ),
    )
  );
}

export function displayLimitWindows(pool: LimitPool) {
  if (pool.driver !== "cursor") return pool.windows;
  const hasAuto = pool.windows.some((window) => window.id === "autoPercentUsed");
  const hasApi = pool.windows.some((window) => window.id === "apiPercentUsed");
  const hideTotal = (hasAuto && hasApi) || hasDuplicateCursorTotal(pool);
  return pool.windows
    .filter((window) => !hideTotal || window.id !== "totalPercentUsed")
    .sort((left, right) => cursorUsageWindowRank(left.id) - cursorUsageWindowRank(right.id));
}

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

function antigravityWindowGroup(window: Pick<ServerProviderUsageWindow, "id" | "label">): {
  readonly rank: number;
  readonly key: string;
} {
  // Older servers separate the family with a dot. The primary family now omits its name.
  const label = window.label.trim().toLowerCase();
  const labelGroup = label.match(/^(.+?)(?: · .+| session| weekly)$/)?.[1]?.trim();
  const idPrefix = window.id.match(/^(.+)-[^-]+$/)?.[1]?.toLowerCase();
  const key =
    idPrefix ?? (labelGroup !== "antigravity" ? labelGroup : null) ?? window.id.toLowerCase();
  if (
    idPrefix === "gemini" ||
    idPrefix?.startsWith("gemini-") ||
    label === "session" ||
    label === "weekly" ||
    label.startsWith("gemini ") ||
    labelGroup?.startsWith("gemini")
  ) {
    return { rank: 0, key: idPrefix ?? "gemini" };
  }
  if (
    idPrefix === "3p" ||
    idPrefix?.startsWith("3p-") ||
    label.startsWith("claude and gpt ") ||
    labelGroup?.includes("claude") ||
    labelGroup?.includes("gpt")
  ) {
    return { rank: 1, key: idPrefix ?? "3p" };
  }
  return { rank: 2, key };
}

function compareUsageWindows(
  driver: ServerProvider["driver"] | undefined,
  left: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
  right: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): number {
  if (driver === "antigravity") {
    const leftGroup = antigravityWindowGroup(left);
    const rightGroup = antigravityWindowGroup(right);
    return (
      leftGroup.rank - rightGroup.rank ||
      leftGroup.key.localeCompare(rightGroup.key) ||
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id)
    );
  }
  return WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind];
}

export function sortUsageWindows<
  T extends Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
>(driver: ServerProvider["driver"] | undefined, windows: readonly T[]): readonly T[] {
  if (driver !== "antigravity" || windows.length < 2) return windows;
  return [...windows].sort((left, right) => compareUsageWindows(driver, left, right));
}

function withOrderedWindows(
  driver: ServerProvider["driver"],
  limits: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  const windows = sortUsageWindows(driver, limits.windows);
  return windows === limits.windows ? limits : { ...limits, windows };
}

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<ServerProvider["driver"], LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver);
    if (list) list.push(account);
    else byDriver.set(account.driver, [account]);
  }
  return [...byDriver].map(([driver, members]) => {
    const orderWindow = members
      .flatMap((account) => account.limits.windows)
      .sort((left, right) => compareUsageWindows(driver, left, right))[0];
    const orderReset = (account: LimitAccount) => {
      const window = account.limits.windows.find(
        (window) => orderWindow && poolKey(driver, window) === poolKey(driver, orderWindow),
      );
      return (
        (window ? resetMillis(poolMember(account, window, now).window) : null) ??
        Number.POSITIVE_INFINITY
      );
    };
    const sorted = [...members].sort(
      (left, right) =>
        orderReset(left) - orderReset(right) ||
        accountSortName(left).localeCompare(accountSortName(right)) ||
        left.key.localeCompare(right.key),
    );
    return { driver, accounts: sorted, windows: poolWindows(sorted, now) };
  });
}

function accountSortName(account: LimitAccount): string {
  return (account.displayName ?? account.email ?? account.key).toLowerCase();
}

const CODEX_PLAN_CAPACITY: Record<string, number> = {
  "ChatGPT Plus Subscription": 1,
  "ChatGPT Pro 100 Subscription": 5,
  "ChatGPT Pro 200 Subscription": 20,
};
// Claude's published plan multipliers describe the session allowance only.
const CLAUDE_SESSION_CAPACITY: Record<string, number> = { Pro: 1, Max: 5, Ultra: 20 };

function planCapacity(account: LimitAccount, kind: ServerProviderUsageWindow["kind"]) {
  if (!account.plan) return undefined;
  if (account.driver === "codex" && (kind === "session" || kind === "weekly")) {
    return CODEX_PLAN_CAPACITY[account.plan];
  }
  if (account.driver === "claudeAgent" && kind === "session") {
    return CLAUDE_SESSION_CAPACITY[account.plan];
  }
  return undefined;
}

// Codex primary/secondary ids name slots; its individual credit cap is a separate allowance.
function poolKey(driver: ServerProvider["driver"], window: ServerProviderUsageWindow): string {
  return driver === "codex" && window.id !== "individual"
    ? window.kind
    : `${window.kind}:${window.id}`;
}

function poolMember(account: LimitAccount, reported: ServerProviderUsageWindow, now: number) {
  const spentWeekly =
    reported.kind === "session"
      ? account.limits.windows.find(
          (window) =>
            window.usedPercent >= 100 &&
            (account.driver === "claudeAgent"
              ? window.id === "seven_day"
              : account.driver === "codex" && window.kind === "weekly"),
        )
      : undefined;
  if (!spentWeekly) return { account, window: reported, refillPercent: reported.usedPercent };

  const weeklyReset = resetMillis(spentWeekly);
  const sessionReset = resetMillis(reported);
  const cutoff = Math.max(now, Date.parse(account.limits.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (
    weeklyReset !== null &&
    sessionReset !== null &&
    weeklyReset > cutoff &&
    sessionReset > cutoff
  ) {
    if (sessionReset <= weeklyReset) {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100;
    } else if (reported.usedPercent >= 100) {
      resetsAt = reported.resetsAt;
      refillPercent = 100;
    } else {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100 - Math.max(0, Math.min(100, reported.usedPercent));
    }
  }
  return {
    account,
    // Suppression is not session spending, so it has no session pace clock.
    window: { ...reported, usedPercent: 100, resetsAt, windowDurationMins: undefined },
    refillPercent,
  };
}

/** Neumaier compensated summation. */
function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  return sum + correction;
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  const byKey = new Map<string, LimitPoolMember[]>();
  for (const account of accounts) {
    for (const reported of account.limits.windows) {
      const member = poolMember(account, reported, now);
      const { window } = member;
      const pooled = poolKey(account.driver, window);
      const key = byKey.get(pooled)?.some((member) => member.account === account)
        ? `${window.kind}:${window.id}`
        : pooled;
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  const pools = [...byKey].map(([key, members]): LimitPoolWindow => {
    const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
    const first = members[0]!.window;
    const id = members[0]!.account.driver === "codex" ? key : first.id;
    // One unknown plan makes the pool incomparable by plan, so every member then counts once.
    const capacities = members.map((m) => planCapacity(m.account, first.kind));
    const weights = capacities.every((capacity) => capacity !== undefined)
      ? capacities
      : members.map(() => 1);
    const weightOf = new Map(members.map((m, index) => [m, weights[index]!]));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    // Sum in value order so reset order cannot change the rounded result.
    const usedPercent =
      compensatedSum(
        members.map((m) => m.window.usedPercent * weightOf.get(m)!).sort((a, b) => a - b),
      ) / totalWeight;
    // Judge pace only for windows with reset clocks; others add spend without elapsed time.
    const timed = members.flatMap((m) => {
      const share = elapsedShare(m.window, now);
      return share === null
        ? []
        : [{ used: m.window.usedPercent, elapsed: share, weight: weightOf.get(m)! }];
    });
    const timedWeight = timed.reduce((sum, t) => sum + t.weight, 0);
    const timedUsed = timed.reduce((sum, t) => sum + t.used * t.weight, 0) / timedWeight;
    const meanElapsed =
      timed.length > 0
        ? timed.reduce((sum, t) => sum + t.elapsed * t.weight, 0) / timedWeight
        : null;
    const resets = members
      .flatMap((member) => {
        const at = resetMillis(member.window);
        return at === null
          ? []
          : [
              {
                member,
                at,
                restoresPercent: Math.round(
                  (member.refillPercent * weightOf.get(member)!) / totalWeight,
                ),
              },
            ];
      })
      .sort((left, right) => left.at - right.at);
    const clampedUsed = Math.max(0, Math.min(100, usedPercent));
    return {
      id,
      kind: first.kind,
      label: first.label,
      members,
      columns: accounts.map(
        (account) => memberByAccount.get(account.key) ?? { account, window: null },
      ),
      usedPercent: Math.round(clampedUsed),
      remainingPercent: Math.round(100 - clampedUsed),
      pace: meanElapsed === null ? null : paceOfShares(timedUsed, meanElapsed),
      paceRemainingPercent: meanElapsed === null ? null : Math.round((1 - meanElapsed) * 100),
      resets,
    };
  });
  const driver = accounts[0]?.driver;
  return pools.sort((left, right) => compareUsageWindows(driver, left, right));
}

const DEFAULT_LIMIT_NOTICE_COPY = {
  needsUsageAccess: () => "Allow usage access to show this agent's limits.",
  unsupported: () => "This account has no subscription limits.",
  probeFailed: () => "Could not read limits.",
  noLimitsReported: () => "No limits reported.",
  unreadProviders: (source: string, providers: string) =>
    `${source}: No Codex, Claude, or Grok accounts. Skipped ${providers}.`,
  noAccountsReported: (source: string) => `${source}: No accounts reported.`,
};

type LimitNoticeCopy = typeof DEFAULT_LIMIT_NOTICE_COPY;

export function limitsNotice(
  limits: ServerProviderUsageLimits,
  copy: LimitNoticeCopy = DEFAULT_LIMIT_NOTICE_COPY,
): string | null {
  if (limits.needsUsageAccess) {
    return copy.needsUsageAccess();
  }
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? copy.unsupported();
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? copy.probeFailed();
  }
  return limits.windows.length === 0 ? copy.noLimitsReported() : null;
}

export function collectLimitNotices(
  presentations: LimitPresentations,
  copy: LimitNoticeCopy = DEFAULT_LIMIT_NOTICE_COPY,
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  // A failed hub read needs no notice when another report already shows the account's row.
  const failedAccounts = unshownFailedHubAccounts(presentations);
  for (const presentation of presentations.values()) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      if (limits?.usageAccessDenied) continue;
      // A bare unsupported means the account has no limits; an external usage link shows its message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message ||
          (limits.externalUsage && provider.auth.status !== "unauthenticated"))
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, copy) : null;
      const name = provider.displayName?.trim() || String(provider.driver);
      if (notice) notices.add(`${label(environmentLabel, name)}: ${notice}`);
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.error) {
        notices.add(`${label(environmentLabel, source.label)}: ${source.error}`);
      } else if (source.accounts.length === 0 && source.unreadProviders?.length) {
        notices.add(
          copy.unreadProviders(
            label(environmentLabel, source.label),
            source.unreadProviders.join(", "),
          ),
        );
      } else if (
        (source.kind === "http" ? (source.quotaAccounts?.length ?? 0) : source.accounts.length) ===
        0
      ) {
        notices.add(copy.noAccountsReported(label(environmentLabel, source.label)));
      }
      for (const account of source.accounts) {
        const name = failedAccounts.get(account);
        if (name === undefined) continue;
        const notice = limitsNotice(account.usageLimits, copy);
        notices.add(`${label(environmentLabel, source.label)} · ${name}: ${notice}`);
      }
    }
  }
  return [...notices];
}

export function remainingPercent(window: ServerProviderUsageWindow): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

export function usageLimitDisplayPercent(remaining: number, showUsed: boolean): number {
  return showUsed ? 100 - remaining : remaining;
}

const USAGE_RING_RADIUS = 7.2;
const USAGE_RING_STROKE_WIDTH = 1.85;
const USAGE_RING_CIRCUMFERENCE = 2 * Math.PI * USAGE_RING_RADIUS;
const USAGE_RING_DUAL_ARC_DEGREES = 136;
const USAGE_RING_DUAL_ARC_LENGTH = (USAGE_RING_DUAL_ARC_DEGREES / 360) * USAGE_RING_CIRCUMFERENCE;
const USAGE_RING_MIN_ROUND_CAP_DASH = 0.001;

// Top and bottom 136-degree arcs centered at (10, 10) with r = 7.2, both anchored on the left
// so remaining quota shrinks right-to-left (and the faded used segment grows right-to-left).
export const COMPOSER_USAGE_RING_GEOMETRY = {
  radius: USAGE_RING_RADIUS,
  strokeWidth: USAGE_RING_STROKE_WIDTH,
  circumference: USAGE_RING_CIRCUMFERENCE,
  dualArcLength: USAGE_RING_DUAL_ARC_LENGTH,
  dualTopArc: "M 3.324 7.303 A 7.2 7.2 0 0 1 16.676 7.303",
  dualBottomArc: "M 3.324 12.697 A 7.2 7.2 0 0 0 16.676 12.697",
  // Single-ring paths starting at 12 o'clock (10, 2.8): counter-clockwise for remaining% so the
  // faded used arc starts at 12 o'clock and grows clockwise down the right side; clockwise for used%.
  singleRingRemaining: "M 10 2.8 A 7.2 7.2 0 1 0 10 17.2 A 7.2 7.2 0 1 0 10 2.8",
  singleRingUsed: "M 10 2.8 A 7.2 7.2 0 1 1 10 17.2 A 7.2 7.2 0 1 1 10 2.8",
} as const;

export interface UsageRingStroke {
  readonly dashLength: number;
  readonly gapLength: number;
  readonly dashOffset: number;
}

/**
 * Computes round-cap-compensated SVG dash geometry so the painted arc length (including both
 * `strokeLinecap="round"` semicircles) matches `percent` of the visible track.
 */
export function usageRingArcStroke(percent: number, mode: "arc" | "ring"): UsageRingStroke | null {
  const clamped = Math.max(0, Math.min(100, percent));
  if (clamped <= 0) return null;
  const { strokeWidth, dualArcLength, circumference } = COMPOSER_USAGE_RING_GEOMETRY;
  const pathLength = mode === "arc" ? dualArcLength : circumference;
  const gapLength = circumference + strokeWidth;
  if (clamped >= 100) {
    return { dashLength: pathLength, gapLength, dashOffset: 0 };
  }
  if (mode === "arc") {
    const visualSpan = pathLength + strokeWidth;
    const dashLength = Math.max(
      USAGE_RING_MIN_ROUND_CAP_DASH,
      (clamped / 100) * visualSpan - strokeWidth,
    );
    return { dashLength, gapLength, dashOffset: 0 };
  }
  // Positive period-wrapped offset aligns the leading round cap to 12 o'clock across web & RN SVG.
  const dashLength = Math.max(
    USAGE_RING_MIN_ROUND_CAP_DASH,
    (clamped / 100) * pathLength - strokeWidth,
  );
  const dashOffset = dashLength + gapLength - strokeWidth / 2;
  return { dashLength, gapLength, dashOffset };
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

export function elapsedShare(window: ServerProviderUsageWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

// The remaining view places even pace at time remaining.
export function paceRemainingPercent(
  window: ServerProviderUsageWindow,
  now: number,
): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

export type LimitPace = "ahead" | "on" | "under";

export function paceOf(window: ServerProviderUsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : paceOfShares(window.usedPercent, elapsed);
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

/** One redeemable reset as clients offer it; `input` already names the chosen credit. */
export interface ResetCreditChoice {
  readonly key: string;
  readonly summary: string;
  readonly actionLabel: string;
  readonly confirmDescription: string;
  readonly availableCount: number;
  readonly input: ProviderConsumeResetCreditInput;
}

export type ResetCountdown =
  | { readonly kind: "now" }
  | { readonly kind: "momentarily" }
  | { readonly kind: "in"; readonly ms: number };

export function resetCountdown(
  window: ServerProviderUsageWindow,
  now: number,
): ResetCountdown | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  if (resetsAt <= now) return { kind: "now" };
  if (resetsAt - now < MINUTE) return { kind: "momentarily" };
  return { kind: "in", ms: resetsAt - now };
}

export const USAGE_LIMITS_COMMAND = {
  name: "usage-limits",
  description: "Show this provider's usage limits",
} satisfies ServerProviderSlashCommand;

export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}

// A hub that could not be read may route any driver. An HTTP quota source never lists accounts
// here, so its failure says nothing about which providers have limits.
const unreadableHub = (source: UsageLimitSourceSnapshots[number]) =>
  source.kind === "cliproxy" && source.error !== undefined && source.accounts.length === 0;

export function hasProviderUsageLimits(
  driver: ServerProvider["driver"],
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): boolean {
  return (
    providersWithLimits(providers).some((provider) => provider.driver === driver) ||
    sources.some(
      (source) =>
        source.accounts.some((account) => account.driver === driver) || unreadableHub(source),
    )
  );
}

export function sameUsageLimitCommandCoverage(
  previous: UsageLimitSourceSnapshots,
  next: UsageLimitSourceSnapshots,
): boolean {
  const coverage = (sources: UsageLimitSourceSnapshots) =>
    new Set(
      sources.flatMap((source) =>
        unreadableHub(source) ? ["*"] : source.accounts.map((account) => String(account.driver)),
      ),
    );
  const before = coverage(previous);
  const after = coverage(next);
  return before.size === after.size && [...before].every((driver) => after.has(driver));
}

/** Advertise on workspace catalogs too, which replace the global command list. */
export function withUsageLimitsCommands(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): ServerProvider[] {
  const supportedDrivers = new Set([
    ...providersWithLimits(providers).map((provider) => provider.driver),
    ...sources.flatMap((source) => source.accounts.map((account) => account.driver)),
  ]);
  const unreadableSource = sources.some(unreadableHub);
  return providers.map((provider) => {
    if (!unreadableSource && !supportedDrivers.has(provider.driver)) return provider;
    const commands = (items: readonly ServerProviderSlashCommand[]) => [
      ...items.filter((command) => command.name !== USAGE_LIMITS_COMMAND.name),
      USAGE_LIMITS_COMMAND,
    ];
    return {
      ...provider,
      slashCommands: commands(provider.slashCommands),
      ...(provider.workspaceSnapshots
        ? {
            workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
              ...snapshot,
              slashCommands: commands(snapshot.slashCommands),
            })),
          }
        : {}),
    };
  });
}

/** The hubs an instance sends its requests through: those whose address is its endpoint. */
export function instanceHubs(
  provider: ServerProvider,
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceSnapshots {
  const endpoint = provider.auth.endpoint;
  return endpoint === undefined ? [] : sources.filter((source) => source.origin === endpoint);
}

/** The hub accounts that serve a model: those that list it, else every account of the driver. */
export function hubRoutes(
  sources: UsageLimitSourceSnapshots,
  driver: ServerProvider["driver"],
  model: string | null,
  options?: { readonly requireListedModel?: boolean },
): (account: UsageLimitSourceAccount) => boolean {
  // Claude Code's 1M-context suffix is not part of the model id a hub routes.
  const full = model?.replace(/\[1m\]$/i, "");
  // The hub routes a thinking suffix such as "gpt-5.2(high)" by its base model when one lists it.
  const base = full?.replace(/\([^)]*\)$/, "");
  const lists = (id: string | undefined) =>
    sources.some((source) => source.accounts.some((account) => account.models?.includes(id ?? "")));
  const slug = lists(base) ? base : full;
  const listed = (account: UsageLimitSourceAccount) =>
    slug !== undefined && account.models?.includes(slug) === true;
  if (options?.requireListedModel) return listed;
  const serving = new Set(
    sources.flatMap((source) => source.accounts.filter(listed).map((account) => account.driver)),
  );
  // Model ids such as "opus" are aliases no hub lists, so no listing falls back to the driver.
  if (serving.size === 0)
    return (account) => account.driver === driver && account.models?.length !== 0;
  // An account whose model list was unreadable may serve the model too.
  return (account) =>
    account.models ? listed(account) : serving.has(account.driver) || account.driver === driver;
}

export function collectProviderUsageLimits(
  instanceId: ProviderInstanceId,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  model: string | null = null,
): UsageLimitsReport | null {
  const selected = providers.find((provider) => provider.instanceId === instanceId);
  if (!selected) return null;
  // Only an instance sent to a hub is known to reach the accounts that hub routes its model to.
  const hubs = instanceHubs(selected, sources);
  const routes =
    hubs.length > 0
      ? hubRoutes(hubs, selected.driver, model)
      : (account: UsageLimitSourceAccount) => account.driver === selected.driver;
  const shownHubs = hubs.length > 0 ? hubs : sources;
  const drivers = new Set(
    shownHubs.flatMap((source) => source.accounts.filter(routes).map((account) => account.driver)),
  );
  if (drivers.size === 0) drivers.add(selected.driver);
  if (![...drivers].some((driver) => hasProviderUsageLimits(driver, providers, sources))) {
    return null;
  }
  const resolveKey = accountKeyResolver([
    ...providers.filter((provider) => provider.enabled).map(nativeReport),
    ...sources.flatMap((source) => source.accounts),
  ]);
  // Behind a hub, a local login counts only when it is one of the accounts the hub routes to.
  const routedKeys =
    hubs.length > 0
      ? new Set(hubs.flatMap((source) => source.accounts.filter(routes).map(resolveKey)))
      : null;
  type NativeSnapshot = { provider: ServerProvider; limits: ServerProviderUsageLimits };
  const nativeByAccount = new Map<
    string,
    { usage: NativeSnapshot; credits: NativeSnapshot | null }
  >();
  for (const provider of providersWithLimits(providers)) {
    if (!drivers.has(provider.driver) || !provider.usageLimits) continue;
    const accountKey = resolveKey(nativeReport(provider));
    if (routedKeys && (accountKey === null || !routedKeys.has(accountKey))) continue;
    const snapshot = { provider, limits: provider.usageLimits };
    const key = accountKey ?? `instance:${provider.instanceId}`;
    const previous = nativeByAccount.get(key);
    const previousUsable = previous ? limitsNotice(previous.usage.limits) === null : false;
    const usable = limitsNotice(snapshot.limits) === null;
    const providerWins =
      !previous ||
      (usable && !previousUsable) ||
      (usable === previousUsable &&
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previous.usage.limits.checkedAt));
    const previousCredit = previous?.credits;
    const credits =
      snapshot.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
        ? snapshot
        : (previousCredit ?? null);
    nativeByAccount.set(key, {
      usage: providerWins ? snapshot : previous.usage,
      credits,
    });
  }
  const native = [...nativeByAccount.values()];
  const nativeAccountKeys = new Set(
    native.flatMap(({ usage: { provider, limits } }) => {
      const key = resolveKey(nativeReport(provider));
      return key && limits.windows.length && !limits.unavailable ? [key] : [];
    }),
  );
  const accounts: Array<UsageLimitsReport["accounts"][number]> = [];
  const notices: string[] = [];
  for (const {
    usage: { provider, limits },
    credits,
  } of native) {
    const key = resolveKey(nativeReport(provider));
    // Only a hub this instance reaches may redeem a credit for its thread.
    const hubCredits = shownHubs
      .flatMap((source) => source.accounts.map((account) => ({ source, account })))
      .filter(
        ({ account }) =>
          key !== null &&
          resolveKey(account) === key &&
          account.usageLimits.resetCredits &&
          !limitsNotice(account.usageLimits),
      )
      .sort(
        (a, b) =>
          Date.parse(b.account.usageLimits.checkedAt) - Date.parse(a.account.usageLimits.checkedAt),
      )[0];
    const hubCreditId = hubCredits?.account.usageLimits.resetCredits?.nextCreditId;
    const showHubCredits =
      hubCredits &&
      (!credits ||
        Date.parse(hubCredits.account.usageLimits.checkedAt) >
          Date.parse(credits.limits.checkedAt));
    const shownCredits = showHubCredits
      ? hubCredits.account.usageLimits.resetCredits
      : credits?.limits.resetCredits;
    const orderedLimits = withOrderedWindows(provider.driver, limits);
    accounts.push({
      id: provider.instanceId,
      driver: provider.driver,
      label: `${provider.displayName?.trim() || String(provider.driver)} [${provider.instanceId}]`,
      ...(provider.auth.label ? { plan: provider.auth.label } : {}),
      instanceId: provider.instanceId,
      resetCreditInput:
        hubCreditId && hubCredits
          ? {
              sourceId: hubCredits.source.id,
              accountId: hubCredits.account.id,
              creditId: hubCreditId,
            }
          : { instanceId: credits?.provider.instanceId ?? provider.instanceId },
      ...(provider.displayName ? { displayName: provider.displayName } : {}),
      ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
      ...(provider.auth.email ? { email: provider.auth.email } : {}),
      limits: shownCredits ? { ...orderedLimits, resetCredits: shownCredits } : orderedLimits,
    });
  }
  for (const source of shownHubs) {
    const matching = source.accounts.filter(routes);
    for (const account of matching) {
      const key = resolveKey(account);
      if (key && nativeAccountKeys.has(key)) continue;
      accounts.push({
        id: `${source.id}:${account.id}`,
        driver: account.driver,
        label: `${source.label} · ${hubAccountName(account)}`,
        sourceLabel: "CLI Proxy",
        ...(account.usageLimits.resetCredits?.nextCreditId
          ? {
              resetCreditInput: {
                sourceId: source.id,
                accountId: account.id,
                creditId: account.usageLimits.resetCredits.nextCreditId,
              },
            }
          : {}),
        ...(account.plan ? { plan: account.plan } : {}),
        ...(account.email ? { email: account.email } : {}),
        limits: withOrderedWindows(account.driver, account.usageLimits),
      });
    }
    if (source.error && (matching.length > 0 || source.accounts.length === 0)) {
      notices.push(`${source.label}: ${source.error}`);
    }
  }
  return { createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)), accounts, notices };
}

export type ComposerUsageTone = "normal" | "warning" | "error";

export interface ComposerUsageWindowItem {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly resetsAt?: string | undefined;
  readonly windowDurationMins?: number | undefined;
  readonly pace: LimitPace | null;
  readonly paceRemainingPercent: number | null;
  readonly tone: ComposerUsageTone;
  readonly accountCount?: number | undefined;
}

export interface ComposerUsageLimitsSummary {
  readonly driver: ServerProvider["driver"];
  /** "dual" when a 5-hour/session window and a longer-term window are both active; otherwise "single". */
  readonly mode: "dual" | "single";
  readonly primary: ComposerUsageWindowItem;
  readonly secondary: ComposerUsageWindowItem | null;
  readonly windows: readonly ComposerUsageWindowItem[];
  readonly extraWindows: readonly ComposerUsageWindowItem[];
  readonly poolId: string | null;
  readonly poolLabel: string | null;
  readonly hasMultiplePools: boolean;
  readonly sourceKind: "plan" | "provider" | "hub" | "http";
  readonly sourceName: string;
  readonly accountCount: number;
  readonly credits: ServerProviderUsageLimits["credits"] | undefined;
  readonly resetCredits: ServerProviderUsageLimits["resetCredits"] | undefined;
  readonly resetCreditInput: ProviderConsumeResetCreditInput | undefined;
  readonly externalUsage: ServerProviderUsageLimits["externalUsage"] | undefined;
  readonly tone: ComposerUsageTone;
}

const COMPOSER_USAGE_ENVIRONMENT = EnvironmentId.make("composer-usage");

function usageToneForRemaining(remaining: number): ComposerUsageTone {
  if (remaining <= 10) return "error";
  if (remaining <= 25) return "warning";
  return "normal";
}

function worstTone(a: ComposerUsageTone, b: ComposerUsageTone | undefined): ComposerUsageTone {
  if (a === "error" || b === "error") return "error";
  if (a === "warning" || b === "warning") return "warning";
  return "normal";
}

function toComposerWindowItem(
  window: ServerProviderUsageWindow,
  now: number,
  override?: {
    readonly remainingPercent?: number;
    readonly usedPercent?: number;
    readonly pace?: LimitPace | null;
    readonly paceRemainingPercent?: number | null;
    readonly resetsAt?: string | undefined;
    readonly accountCount?: number | undefined;
  },
): ComposerUsageWindowItem {
  const remaining = override?.remainingPercent ?? remainingPercent(window);
  const used = override?.usedPercent ?? Math.round(Math.max(0, Math.min(100, window.usedPercent)));
  return {
    id: window.id,
    kind: window.kind,
    label: window.label,
    usedPercent: used,
    remainingPercent: remaining,
    ...(override?.resetsAt !== undefined
      ? override.resetsAt
        ? { resetsAt: override.resetsAt }
        : {}
      : window.resetsAt
        ? { resetsAt: window.resetsAt }
        : {}),
    ...(window.windowDurationMins !== undefined
      ? { windowDurationMins: window.windowDurationMins }
      : {}),
    pace: override?.pace !== undefined ? override.pace : paceOf(window, now),
    paceRemainingPercent:
      override?.paceRemainingPercent !== undefined
        ? override.paceRemainingPercent
        : paceRemainingPercent(window, now),
    tone: usageToneForRemaining(remaining),
    ...(override?.accountCount !== undefined ? { accountCount: override.accountCount } : {}),
  };
}

function buildComposerSummaryFromWindows(input: {
  readonly driver: ServerProvider["driver"];
  readonly windows: readonly ComposerUsageWindowItem[];
  readonly extraWindows: readonly ComposerUsageWindowItem[];
  readonly poolId: string | null;
  readonly poolLabel: string | null;
  readonly hasMultiplePools: boolean;
  readonly sourceKind: ComposerUsageLimitsSummary["sourceKind"];
  readonly sourceName: string;
  readonly accountCount: number;
  readonly credits: ServerProviderUsageLimits["credits"] | undefined;
  readonly resetCredits: ServerProviderUsageLimits["resetCredits"] | undefined;
  readonly resetCreditInput: ProviderConsumeResetCreditInput | undefined;
  readonly externalUsage: ServerProviderUsageLimits["externalUsage"] | undefined;
}): ComposerUsageLimitsSummary | null {
  if (input.windows.length === 0) return null;
  const sessionWindow = input.windows.find((window) => window.kind === "session") ?? null;
  const weeklyWindows = input.windows.filter((window) => window.kind === "weekly");
  const bindingWeekly =
    weeklyWindows.length > 0
      ? weeklyWindows.reduce((tightest, candidate) =>
          candidate.usedPercent > tightest.usedPercent ? candidate : tightest,
        )
      : null;
  const monthlyWindow = input.windows.find((window) => window.kind === "monthly") ?? null;
  const secondaryCandidate = bindingWeekly ?? monthlyWindow;
  const dual = sessionWindow !== null && secondaryCandidate !== null;
  const primary = dual
    ? sessionWindow
    : (sessionWindow ??
      bindingWeekly ??
      monthlyWindow ??
      input.windows.reduce((tightest, candidate) =>
        candidate.usedPercent > tightest.usedPercent ? candidate : tightest,
      ));
  const secondary = dual ? secondaryCandidate : null;
  return {
    driver: input.driver,
    mode: dual ? "dual" : "single",
    primary,
    secondary,
    windows: input.windows,
    extraWindows: input.extraWindows,
    poolId: input.poolId,
    poolLabel: input.poolLabel,
    hasMultiplePools: input.hasMultiplePools,
    sourceKind: input.sourceKind,
    sourceName: input.sourceName,
    accountCount: input.accountCount,
    credits: input.credits,
    resetCredits: input.resetCredits,
    resetCreditInput: input.resetCreditInput,
    externalUsage: input.externalUsage,
    tone: worstTone(primary.tone, secondary?.tone),
  };
}

/**
 * Resolves the active model's quota pool and dual/single ring representation for the chat composer.
 * Shared across web, desktop, mobile, and mobile-nitro so every client renders the exact same pool.
 */
export function resolveComposerUsageLimits(input: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): ComposerUsageLimitsSummary | null {
  const { providerInstanceId, model, providers, sources, now } = input;
  if (providerInstanceId === null) return null;
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;

  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  const reportOwn = report?.accounts.find((entry) => entry.instanceId === provider.instanceId);
  const ownLimits = reportOwn?.limits ?? provider.usageLimits;
  const ownReadable = ownLimits !== undefined && limitsNotice(ownLimits) === null;

  // 1. Native / instance limits when readable.
  if (ownReadable) {
    const selected = selectUsageWindowsForModel({
      driver: provider.driver,
      windows: ownLimits.windows,
      models: provider.models,
      model,
    });
    if (selected.windows.length > 0) {
      const planLabel = provider.auth.label?.trim() || null;
      const providerName =
        provider.displayName?.trim() ||
        PROVIDER_DISPLAY_NAMES[provider.driver] ||
        String(provider.driver);
      return buildComposerSummaryFromWindows({
        driver: provider.driver,
        windows: selected.windows.map((window) => toComposerWindowItem(window, now)),
        extraWindows: selected.extraWindows.map((window) => toComposerWindowItem(window, now)),
        poolId: selected.poolId,
        poolLabel: selected.poolLabel,
        hasMultiplePools: selected.hasMultiplePools,
        sourceKind: planLabel ? "plan" : "provider",
        sourceName: planLabel ?? providerName,
        accountCount: 1,
        credits: ownLimits.credits,
        resetCredits: ownLimits.resetCredits,
        resetCreditInput: reportOwn?.resetCreditInput ?? { instanceId: provider.instanceId },
        externalUsage: ownLimits.externalUsage,
      });
    }
  }

  // 2. CLIProxyAPI hub routed accounts for this instance + model.
  const hubs = instanceHubs(provider, sources);
  if (hubs.length > 0) {
    const routes = hubRoutes(hubs, provider.driver, model);
    const routed = hubs.map((source) => ({
      ...source,
      accounts: source.accounts.filter(routes),
    }));
    const readable = routed
      .flatMap((source) => source.accounts)
      .filter((account) => limitsNotice(account.usageLimits) === null);
    if (readable.length > 0) {
      const signedIn = providers.filter((candidate) =>
        readable.some(
          (account) =>
            account.driver === candidate.driver &&
            account.workspaceId === candidate.auth.workspaceId &&
            account.email !== undefined &&
            account.email.toLowerCase() === candidate.auth.email?.toLowerCase(),
        ),
      );
      const presentations = new Map([
        [
          COMPOSER_USAGE_ENVIRONMENT,
          {
            entry: { target: { label: "" } },
            serverConfig: { providers: signedIn, usageLimitSources: routed },
          },
        ],
      ]);
      const pools = collectLimitPools(collectLimitAccounts(presentations), now);
      const pool = pools.find((entry) => entry.driver === provider.driver) ?? pools[0];
      if (pool) {
        const rawWindows = displayLimitWindows(pool).map(
          (poolWindow): ServerProviderUsageWindow => {
            const sample = poolWindow.members[0]?.window;
            const nextReset = poolWindow.resets.find(
              (reset) =>
                reset.at > now && (poolWindow.members.length === 1 || reset.restoresPercent > 0),
            );
            return {
              id: poolWindow.id,
              kind: poolWindow.kind,
              label: poolWindow.label,
              usedPercent: poolWindow.usedPercent,
              ...(sample?.modelIds ? { modelIds: sample.modelIds } : {}),
              ...(sample?.providerIds ? { providerIds: sample.providerIds } : {}),
              ...(sample?.poolId ? { poolId: sample.poolId } : {}),
              ...(sample?.poolLabel ? { poolLabel: sample.poolLabel } : {}),
              ...(sample?.poolDescription ? { poolDescription: sample.poolDescription } : {}),
              ...(sample?.windowDurationMins !== undefined
                ? { windowDurationMins: sample.windowDurationMins }
                : {}),
              ...(nextReset
                ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(nextReset.at)) }
                : sample?.resetsAt
                  ? { resetsAt: sample.resetsAt }
                  : {}),
            };
          },
        );
        const poolWindowByKey = new Map(
          displayLimitWindows(pool).map((w) => [`${w.kind}:${w.id}`, w] as const),
        );
        const selected = selectUsageWindowsForModel({
          driver: pool.driver,
          windows: rawWindows,
          models: provider.models,
          model,
        });
        const toHubItem = (window: ServerProviderUsageWindow) => {
          const pw = poolWindowByKey.get(`${window.kind}:${window.id}`);
          return toComposerWindowItem(
            window,
            now,
            pw
              ? {
                  remainingPercent: pw.remainingPercent,
                  usedPercent: pw.usedPercent,
                  pace: pw.pace,
                  paceRemainingPercent: pw.paceRemainingPercent,
                  accountCount: pw.members.length,
                }
              : undefined,
          );
        };
        const sourceLabels = [
          ...new Set(routed.filter((s) => s.accounts.length > 0).map((s) => s.label)),
        ];
        const summary = buildComposerSummaryFromWindows({
          driver: pool.driver,
          windows: selected.windows.map(toHubItem),
          extraWindows: selected.extraWindows.map(toHubItem),
          poolId: selected.poolId,
          poolLabel: selected.poolLabel,
          hasMultiplePools: selected.hasMultiplePools,
          sourceKind: "hub",
          sourceName: sourceLabels.join(", ") || "CLI Proxy",
          accountCount: pool.accounts.length,
          credits: undefined,
          resetCredits: undefined,
          resetCreditInput: undefined,
          externalUsage: undefined,
        });
        if (summary) return summary;
      }
    }
  }

  // 3. HTTP quota source bound to this providerInstanceId.
  for (const source of sources) {
    if (source.kind !== "http") continue;
    const account = source.quotaAccounts?.find(
      (candidate) =>
        candidate.providerInstanceId === providerInstanceId && candidate.windows.length > 0,
    );
    if (!account) continue;
    const windows = sortUsageWindows(provider.driver, account.windows);
    return buildComposerSummaryFromWindows({
      driver: provider.driver,
      windows: windows.map((window) => toComposerWindowItem(window, now)),
      extraWindows: [],
      poolId: null,
      poolLabel: null,
      hasMultiplePools: false,
      sourceKind: "http",
      sourceName: account.label,
      accountCount: 1,
      credits: undefined,
      resetCredits: undefined,
      resetCreditInput: undefined,
      externalUsage: undefined,
    });
  }

  return null;
}
