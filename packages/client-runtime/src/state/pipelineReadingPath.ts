import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import type * as Api from "@t3tools/contracts/pipelineReadingPath";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createEnvironmentQueryAtomFamily } from "./runtime.ts";

function request<A, E, R>(
  input: Omit<
    Parameters<typeof executeConnectedEnvironmentHttpRequest<"pipelineReadingPath", A, E, R>>[0],
    "group"
  >,
) {
  return executeConnectedEnvironmentHttpRequest({ group: "pipelineReadingPath", ...input });
}

export function createDiffClient<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  return {
    workspace: createEnvironmentQueryAtomFamily(runtime, {
      label: "diff:workspace",
      idleTtlMs: 5 * 60_000,
      execute: (payload: typeof Api.WorkspaceRequest.Type) =>
        request({
          method: "POST",
          timeoutMs: 30_000,
          url: (urls) => urls.workspace(),
          request: ({ client, headers }) => client.workspace({ payload, headers }),
        }),
    }),
    document: createEnvironmentQueryAtomFamily(runtime, {
      label: "diff:document",
      idleTtlMs: 5 * 60_000,
      execute: (payload: typeof Api.DocumentRequest.Type) =>
        request({
          method: "POST",
          timeoutMs: 30_000,
          url: (urls) => urls.document(),
          request: ({ client, headers }) => client.document({ payload, headers }),
        }),
    }),
    inspect: createEnvironmentQueryAtomFamily(runtime, {
      label: "diff:inspect",
      idleTtlMs: 5 * 60_000,
      execute: (payload: typeof Api.InspectRequest.Type) =>
        request({
          method: "POST",
          timeoutMs: 30_000,
          url: (urls) => urls.inspect(),
          request: ({ client, headers }) => client.inspect({ payload, headers }),
        }),
    }),
    search: createEnvironmentQueryAtomFamily(runtime, {
      label: "diff:search",
      idleTtlMs: 60_000,
      execute: (payload: typeof Api.SearchRequest.Type) =>
        request({
          method: "POST",
          timeoutMs: 30_000,
          url: (urls) => urls.search(),
          request: ({ client, headers }) => client.search({ payload, headers }),
        }),
    }),
  };
}

export type DiffMode = "source" | "review" | "unified" | "preview";
export type WorkbenchSidebarTab = "changes" | "files" | "chains";
export interface DiffDestination {
  readonly projectId?: typeof Api.WorkspaceRequest.Type.projectId;
  readonly service?: string;
  readonly pullNumber?: number;
  readonly digest?: string;
  readonly path?: string;
  readonly folder?: string;
  readonly line?: number;
  readonly mode?: DiffMode;
  readonly maximize?: boolean;
  readonly sidebarTab?: WorkbenchSidebarTab;
}
export function resolveDiffDestination(
  data: Api.WorkspaceSnapshot,
  destination: DiffDestination | undefined,
) {
  if (!destination || destination.service || data.services.length < 2) return destination;
  const { path, folder } = destination;
  const target = folder === undefined ? path : folder + "/";
  if (
    !target ||
    (folder === undefined
      ? data.files.includes(target)
      : data.files.some((file) => file.startsWith(target)))
  )
    return destination;
  const service = data.services.find(({ name }) => target.startsWith(name + "/"));
  if (!service) return destination;
  const relative = target.slice(service.name.length + 1);
  return {
    ...destination,
    service: service.name,
    ...(folder === undefined ? { path: relative } : { folder: relative.slice(0, -1) }),
  };
}

export { parseReadingChain } from "@t3tools/contracts/pipelineReadingPath";

const PATH_TRIGRAM_BUCKETS = 1 << 15;
const PATH_TRIGRAM_MASK = PATH_TRIGRAM_BUCKETS - 1;

function pathTrigramHash(c0: number, c1: number, c2: number) {
  let h = (c0 * 37 + c1) * 37 + c2;
  h ^= h >>> 13;
  return h & PATH_TRIGRAM_MASK;
}

interface PreparedPaths {
  readonly lower: readonly string[];
  readonly baseStart: Int32Array;
  readonly lenPenalty: Float64Array;
  readonly charMask: Uint32Array;
  trigrams: (number[] | undefined)[] | null;
}

const preparedPathsCache = new WeakMap<readonly string[], PreparedPaths>();

function charMaskOf(text: string): number {
  let mask = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 97 && code <= 122) mask |= 1 << (code - 97);
    else if (code >= 48 && code <= 57) mask |= 1 << 26;
    else if (code === 47) mask |= 1 << 27;
    else if (code === 46) mask |= 1 << 28;
    else if (code === 45) mask |= 1 << 29;
    else if (code === 95) mask |= 1 << 30;
  }
  return mask >>> 0;
}

function preparePaths(paths: readonly string[]): PreparedPaths {
  const cached = preparedPathsCache.get(paths);
  if (cached) return cached;
  const count = paths.length;
  const lower = new Array<string>(count);
  const baseStart = new Int32Array(count);
  const lenPenalty = new Float64Array(count);
  const charMask = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const text = paths[i]!.toLowerCase();
    lower[i] = text;
    baseStart[i] = text.lastIndexOf("/") + 1;
    lenPenalty[i] = text.length / 50;
    charMask[i] = charMaskOf(text);
  }
  const prepared: PreparedPaths = { lower, baseStart, lenPenalty, charMask, trigrams: null };
  preparedPathsCache.set(paths, prepared);
  return prepared;
}

function ensurePathTrigrams(prepared: PreparedPaths): (number[] | undefined)[] {
  if (prepared.trigrams) return prepared.trigrams;
  const postings = new Array<number[] | undefined>(PATH_TRIGRAM_BUCKETS);
  const seen = new Int32Array(PATH_TRIGRAM_BUCKETS).fill(-1);
  const { lower } = prepared;
  for (let id = 0; id < lower.length; id++) {
    const text = lower[id]!;
    const len = text.length;
    if (len < 3) continue;
    let c0 = text.charCodeAt(0);
    let c1 = text.charCodeAt(1);
    for (let i = 2; i < len; i++) {
      const c2 = text.charCodeAt(i);
      const key = pathTrigramHash(c0, c1, c2);
      if (seen[key] !== id) {
        seen[key] = id;
        const list = postings[key];
        if (list === undefined) postings[key] = [id];
        else list.push(id);
      }
      c0 = c1;
      c1 = c2;
    }
  }
  prepared.trigrams = postings;
  return postings;
}

function intersectSortedIds(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  if (a.length === 0 || b.length === 0) return out;
  if (a.length * 8 < b.length) {
    let lo = 0;
    for (let i = 0; i < a.length; i++) {
      const target = a[i]!;
      let hi = b.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const val = b[mid]!;
        if (val === target) {
          out.push(target);
          lo = mid + 1;
          break;
        }
        if (val < target) lo = mid + 1;
        else hi = mid - 1;
      }
      if (lo >= b.length) break;
    }
    return out;
  }
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const va = a[i]!;
    const vb = b[j]!;
    if (va === vb) {
      out.push(va);
      i++;
      j++;
    } else if (va < vb) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

function substringCandidates(prepared: PreparedPaths, needle: string): readonly number[] {
  const postings = ensurePathTrigrams(prepared);
  const lists: (readonly number[])[] = [];
  let c0 = needle.charCodeAt(0);
  let c1 = needle.charCodeAt(1);
  for (let i = 2; i < needle.length; i++) {
    const c2 = needle.charCodeAt(i);
    const list = postings[pathTrigramHash(c0, c1, c2)];
    if (list === undefined || list.length === 0) return [];
    lists.push(list);
    c0 = c1;
    c1 = c2;
  }
  if (lists.length === 1) return lists[0]!;
  lists.sort((a, b) => a.length - b.length);
  let current = lists[0]!;
  for (let i = 1; i < lists.length; i++) {
    current = intersectSortedIds(current, lists[i]!);
    if (current.length === 0) return [];
  }
  return current;
}

interface ScoredHit {
  readonly path: string;
  readonly score: number;
  readonly index: number;
}

function worseHit(a: ScoredHit, b: ScoredHit) {
  return a.score < b.score || (a.score === b.score && a.index > b.index);
}

function siftUp(heap: ScoredHit[], idx: number) {
  const item = heap[idx]!;
  while (idx > 0) {
    const parent = (idx - 1) >>> 1;
    if (!worseHit(item, heap[parent]!)) break;
    heap[idx] = heap[parent]!;
    idx = parent;
  }
  heap[idx] = item;
}

function siftDown(heap: ScoredHit[], idx: number) {
  const len = heap.length;
  const item = heap[idx]!;
  while (true) {
    const left = (idx << 1) + 1;
    if (left >= len) break;
    const right = left + 1;
    const child = right < len && worseHit(heap[right]!, heap[left]!) ? right : left;
    if (!worseHit(heap[child]!, item)) break;
    heap[idx] = heap[child]!;
    idx = child;
  }
  heap[idx] = item;
}

function pushTopHit(heap: ScoredHit[], limit: number, path: string, score: number, index: number) {
  if (heap.length < limit) {
    heap.push({ path, score, index });
    siftUp(heap, heap.length - 1);
  } else if (score > heap[0]!.score || (score === heap[0]!.score && index < heap[0]!.index)) {
    heap[0] = { path, score, index };
    siftDown(heap, 0);
  }
}

function subsequenceScore(text: string, needleCodes: Uint16Array, needleLen: number): number {
  const textLen = text.length;
  const c0 = needleCodes[0]!;
  let p = 0;
  while (p < textLen && text.charCodeAt(p) !== c0) p++;
  if (p >= textLen) return -1;
  let score = p === 0 ? 4 : 0;
  p++;
  for (let k = 1; k < needleLen; k++) {
    const target = needleCodes[k]!;
    if (p < textLen && text.charCodeAt(p) === target) {
      score += 4;
      p++;
      continue;
    }
    p++;
    while (p < textLen && text.charCodeAt(p) !== target) p++;
    if (p >= textLen) return -1;
    p++;
  }
  return score;
}

function fuzzyFiles(paths: readonly string[], query: string) {
  const needle = query.toLowerCase();
  if (!needle) return paths.slice(0, 100);
  const prepared = preparePaths(paths);
  const { lower, baseStart, lenPenalty, charMask } = prepared;
  const queryMask = charMaskOf(needle);
  const needleLen = needle.length;
  const limit = 100;
  let hasSurrogates = false;
  const needleCodes = new Uint16Array(needleLen);
  for (let i = 0; i < needleLen; i++) {
    const code = needle.charCodeAt(i);
    needleCodes[i] = code;
    if (code >= 0xd800 && code <= 0xdfff) hasSurrogates = true;
  }
  const heap: ScoredHit[] = [];
  const maxNonContiguous = 4 * (needleLen - 1);

  if (needleLen >= 3 && !hasSurrogates) {
    const candidates = substringCandidates(prepared, needle);
    for (let ci = 0; ci < candidates.length; ci++) {
      const i = candidates[ci]!;
      const text = lower[i]!;
      const hasSub = text.startsWith(needle, baseStart[i]!) ? 100 : text.includes(needle) ? 50 : 0;
      if (hasSub === 0) continue;
      const subseq = subsequenceScore(text, needleCodes, needleLen);
      if (subseq < 0) continue;
      pushTopHit(heap, limit, paths[i]!, subseq + (hasSub - lenPenalty[i]!), i);
    }
    // Non-contiguous matches stay strictly below 4*(L-1), so 100 contiguous hits above it are final.
    if (heap.length === limit && heap[0]!.score >= maxNonContiguous) {
      heap.sort((a, b) => b.score - a.score || a.index - b.index);
      return heap.map((hit) => hit.path);
    }
    let visited: Set<number> | null = null;
    if (candidates.length > 0) {
      visited = new Set<number>();
      for (let ci = 0; ci < candidates.length; ci++) {
        const i = candidates[ci]!;
        if (lower[i]!.includes(needle)) visited.add(i);
      }
    }
    for (let i = 0; i < paths.length; i++) {
      if ((charMask[i]! & queryMask) !== queryMask) continue;
      if (visited?.has(i)) continue;
      if (heap.length === limit && maxNonContiguous - lenPenalty[i]! < heap[0]!.score) continue;
      const subseq = subsequenceScore(lower[i]!, needleCodes, needleLen);
      if (subseq < 0) continue;
      pushTopHit(heap, limit, paths[i]!, subseq - lenPenalty[i]!, i);
    }
    heap.sort((a, b) => b.score - a.score || a.index - b.index);
    return heap.map((hit) => hit.path);
  }

  const needleChars = Array.from(needle);
  for (let i = 0; i < paths.length; i++) {
    if ((charMask[i]! & queryMask) !== queryMask) continue;
    const text = lower[i]!;
    let subseq: number;
    if (!hasSurrogates) {
      subseq = subsequenceScore(text, needleCodes, needleLen);
    } else {
      let index = 0;
      subseq = 0;
      for (let k = 0; k < needleChars.length; k++) {
        const at = text.indexOf(needleChars[k]!, index);
        if (at < 0) {
          subseq = -1;
          break;
        }
        if (at === index) subseq += 4;
        index = at + 1;
      }
    }
    if (subseq < 0) continue;
    const score =
      subseq +
      ((text.startsWith(needle, baseStart[i]!) ? 100 : text.includes(needle) ? 50 : 0) -
        lenPenalty[i]!);
    pushTopHit(heap, limit, paths[i]!, score, i);
  }
  heap.sort((a, b) => b.score - a.score || a.index - b.index);
  return heap.map((hit) => hit.path);
}

type FileTreeNode = { path: string; name: string; children: Map<string, FileTreeNode> };
type FileTreeResult = { root: Map<string, FileTreeNode>; folders: Set<string> };
const fileTreeCache = new WeakMap<readonly string[], FileTreeResult>();

export function fileTree(paths: readonly string[]) {
  const cached = fileTreeCache.get(paths);
  if (cached) return cached;
  const root = new Map<string, FileTreeNode>();
  const folders = new Set<string>();
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!;
    let parent = root;
    let start = 0;
    while (true) {
      const slash = path.indexOf("/", start);
      const isFile = slash < 0;
      const name = isFile ? path.slice(start) : path.slice(start, slash);
      const prefix = isFile ? path : path.slice(0, slash);
      if (!isFile) folders.add(prefix);
      let node = parent.get(name);
      if (!node) {
        node = { path: prefix, name, children: new Map() };
        parent.set(name, node);
      }
      if (isFile) break;
      parent = node.children;
      start = slash + 1;
    }
  }
  const result = { root, folders };
  fileTreeCache.set(paths, result);
  return result;
}
export function ancestors(path: string) {
  const result: string[] = [];
  for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1))
    result.push(path.slice(0, at));
  return result;
}
export function workbenchRows(doc: Api.WorkbenchDocument, mode: Exclude<DiffMode, "preview">) {
  const head = doc.head.split(/\r?\n/),
    base = doc.base.split(/\r?\n/);
  type Hunk = Api.WorkbenchDocument["hunks"][number];
  const rows: { text: string; line: number; old: boolean; hunk?: Hunk | undefined }[] = [];
  const changed = new Map<number, Hunk>();
  const deleted = new Map<number, Hunk[]>();
  for (const hunk of mode === "source" ? [] : doc.hunks) {
    for (let i = 0; i < Math.max(1, hunk.added); i++)
      changed.set(Math.min(hunk.first + i, head.length), hunk);
    if (hunk.removed) {
      const at = Math.min(hunk.first, head.length + 1);
      deleted.set(at, [...(deleted.get(at) ?? []), hunk]);
    }
  }
  for (let line = 1; line <= head.length + 1; line++) {
    if (mode === "unified")
      for (const hunk of deleted.get(line) ?? []) {
        for (let n = hunk.oldFirst; n < hunk.oldFirst + hunk.removed; n++)
          rows.push({ text: base[n - 1] ?? "", line: n, old: true, hunk });
      }
    if (line <= head.length)
      rows.push({ text: head[line - 1]!, line, old: false, hunk: changed.get(line) });
  }
  return rows;
}

export function foldRanges(lines: readonly string[]) {
  const ranges = new Map<number, number>();
  const stack: { line: number; indent: number }[] = [];
  for (const [i, text] of lines.entries()) {
    if (!text.trim()) continue;
    const indent = text.search(/\S/);
    while (stack.length && stack.at(-1)!.indent >= indent) {
      const start = stack.pop()!.line;
      if (i + 1 - start > 1) ranges.set(start, i + 1);
    }
    if (/[[{(:]\s*(?:\/\/.*)?$/.test(text)) stack.push({ line: i + 1, indent });
  }
  for (const { line } of stack) if (lines.length > line) ranges.set(line, lines.length);
  return ranges;
}

export type UsageScope = "all" | "changed" | "production" | "tests";
export const defaultUsageFilters = {
  imports: true,
  reads: true,
  writes: true,
  directories: false,
  comments: true,
  preview: false,
};

const INDEX_FILE_RE = /^index\./i;
const MARKDOWN_FILE_RE = /\.mdx?$/i;

function suffixStartAtDepth(path: string, depth: number): number {
  let pos = path.length;
  for (let d = 0; d < depth; d++) {
    const slash = path.lastIndexOf("/", pos - 1);
    if (slash < 0) return 0;
    pos = slash;
  }
  return pos + 1;
}

function computeDisambiguatedLabels(paths: ReadonlySet<string>): Map<string, string> {
  const labels = new Map<string, string>();
  let pending: { readonly path: string; start: number }[] = [];
  for (const path of paths) {
    pending.push({ path, start: suffixStartAtDepth(path, 3) });
  }
  while (pending.length > 0) {
    const counts = new Map<string, number>();
    const suffixes = new Array<string>(pending.length);
    for (let i = 0; i < pending.length; i++) {
      const entry = pending[i]!;
      const suffix = entry.start === 0 ? entry.path : entry.path.slice(entry.start);
      suffixes[i] = suffix;
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
    }
    const next: { readonly path: string; start: number }[] = [];
    for (let i = 0; i < pending.length; i++) {
      const entry = pending[i]!;
      const suffix = suffixes[i]!;
      if (counts.get(suffix)! <= 1 || entry.start === 0) {
        labels.set(entry.path, suffix);
      } else {
        const prevSlash = entry.path.lastIndexOf("/", entry.start - 2);
        next.push({ path: entry.path, start: prevSlash < 0 ? 0 : prevSlash + 1 });
      }
    }
    pending = next;
  }
  return labels;
}

export function usageRows(
  references: readonly Api.CodeLocation[],
  changes: Api.WorkspaceSnapshot["changes"],
  scope: UsageScope,
  filters: typeof defaultUsageFilters,
) {
  const changed = scope === "changed" ? new Set(changes.map((item) => item.path)) : null;
  const names = filters.directories ? null : new Map<string, Set<string>>();
  if (names) {
    for (let i = 0; i < references.length; i++) {
      const path = references[i]!.path;
      const slash = path.lastIndexOf("/");
      const name = slash < 0 ? path : path.slice(slash + 1);
      let paths = names.get(name);
      if (!paths) {
        paths = new Set<string>();
        names.set(name, paths);
      }
      paths.add(path);
    }
  }
  const groupLabels = new Map<string, Map<string, string>>();
  const singleLabels = new Map<string, string>();
  const rows: {
    hit: Api.CodeLocation;
    kind: NonNullable<Api.CodeLocation["kind"]>;
    label: string;
  }[] = [];
  for (let i = 0; i < references.length; i++) {
    const hit = references[i]!;
    if (changed && !changed.has(hit.path)) continue;
    if (scope === "tests" || scope === "production") {
      const inTests = hit.inTests ?? isTestChangedFile(hit.path);
      if (inTests !== (scope === "tests")) continue;
    }
    const kind =
      hit.kind ?? (hit.imported ? "import" : MARKDOWN_FILE_RE.test(hit.path) ? "comment" : "read");
    const visible =
      kind === "import" || kind === "export"
        ? filters.imports
        : kind === "write"
          ? filters.writes
          : kind === "comment"
            ? filters.comments
            : filters.reads;
    if (!visible) continue;
    let label: string;
    if (filters.directories) {
      label = hit.path;
    } else {
      const slash = hit.path.lastIndexOf("/");
      const name = slash < 0 ? hit.path : hit.path.slice(slash + 1);
      const paths = names!.get(name)!;
      if (paths.size > 1) {
        let labels = groupLabels.get(name);
        if (!labels) {
          labels = computeDisambiguatedLabels(paths);
          groupLabels.set(name, labels);
        }
        label = labels.get(hit.path)!;
      } else if (INDEX_FILE_RE.test(name)) {
        let cached = singleLabels.get(hit.path);
        if (cached === undefined) {
          const parts = hit.path.split("/");
          cached = parts.length <= 3 ? hit.path : parts.slice(-3).join("/");
          singleLabels.set(hit.path, cached);
        }
        label = cached;
      } else {
        label = name;
      }
    }
    rows.push({ hit, kind, label });
  }
  return rows;
}

export interface WorkbenchTabState<T extends { readonly path: string }> {
  readonly tabs: readonly T[];
  readonly pinned: ReadonlySet<string>;
  readonly active: T | null;
}

function nextActiveTab<T extends { readonly path: string }>(
  before: readonly T[],
  remaining: readonly T[],
  activePath: string | null,
): T | null {
  if (remaining.length === 0) return null;
  if (activePath !== null) {
    const kept = remaining.find((tab) => tab.path === activePath);
    if (kept) return kept;
    const oldIndex = before.findIndex((tab) => tab.path === activePath);
    if (oldIndex >= 0) {
      const remainingPaths = new Set(remaining.map((tab) => tab.path));
      for (let i = oldIndex + 1; i < before.length; i++) {
        if (remainingPaths.has(before[i]!.path)) {
          return remaining.find((tab) => tab.path === before[i]!.path) ?? remaining.at(-1)!;
        }
      }
      for (let i = oldIndex - 1; i >= 0; i--) {
        if (remainingPaths.has(before[i]!.path)) {
          return remaining.find((tab) => tab.path === before[i]!.path) ?? remaining[0]!;
        }
      }
    }
  }
  return remaining.at(-1) ?? null;
}

function prunePinned<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
): ReadonlySet<string> {
  const open = new Set(tabs.map((tab) => tab.path));
  const next = new Set<string>();
  for (const path of pinned) {
    if (open.has(path)) next.add(path);
  }
  return next;
}

export function closeWorkbenchTab<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  activePath: string | null,
  targetPath: string,
): WorkbenchTabState<T> {
  const remaining = tabs.filter((tab) => tab.path !== targetPath);
  const nextPinned = new Set(pinned);
  nextPinned.delete(targetPath);
  return {
    tabs: remaining,
    pinned: nextPinned,
    active: nextActiveTab(tabs, remaining, activePath),
  };
}

export function closeOtherWorkbenchTabs<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  targetPath: string,
): WorkbenchTabState<T> {
  const remaining = tabs.filter((tab) => tab.path === targetPath || pinned.has(tab.path));
  const target = remaining.find((tab) => tab.path === targetPath) ?? remaining.at(-1) ?? null;
  return { tabs: remaining, pinned: prunePinned(remaining, pinned), active: target };
}

export function closeAllWorkbenchTabs<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  activePath: string | null,
): WorkbenchTabState<T> {
  const hasUnpinned = tabs.some((tab) => !pinned.has(tab.path));
  if (!hasUnpinned) {
    return { tabs: [], pinned: new Set(), active: null };
  }
  const remaining = tabs.filter((tab) => pinned.has(tab.path));
  return {
    tabs: remaining,
    pinned: prunePinned(remaining, pinned),
    active: nextActiveTab(tabs, remaining, activePath),
  };
}

export function closeUnmodifiedWorkbenchTabs<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  changedPaths: ReadonlySet<string>,
  activePath: string | null,
): WorkbenchTabState<T> {
  const remaining = tabs.filter((tab) => pinned.has(tab.path) || changedPaths.has(tab.path));
  return {
    tabs: remaining,
    pinned: prunePinned(remaining, pinned),
    active: nextActiveTab(tabs, remaining, activePath),
  };
}

export function closeWorkbenchTabsToSide<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  targetPath: string,
  side: "left" | "right",
  activePath: string | null,
): WorkbenchTabState<T> {
  const index = tabs.findIndex((tab) => tab.path === targetPath);
  if (index < 0)
    return { tabs, pinned, active: tabs.find((tab) => tab.path === activePath) ?? null };
  const remaining = tabs.filter(
    (tab, i) => pinned.has(tab.path) || (side === "left" ? i >= index : i <= index),
  );
  return {
    tabs: remaining,
    pinned: prunePinned(remaining, pinned),
    active: nextActiveTab(tabs, remaining, activePath),
  };
}

export function togglePinWorkbenchTab<T extends { readonly path: string }>(
  tabs: readonly T[],
  pinned: ReadonlySet<string>,
  targetPath: string,
): { readonly tabs: readonly T[]; readonly pinned: ReadonlySet<string> } {
  const nextPinned = new Set(pinned);
  if (nextPinned.has(targetPath)) nextPinned.delete(targetPath);
  else nextPinned.add(targetPath);
  const pinnedTabs = tabs.filter((tab) => nextPinned.has(tab.path));
  const unpinnedTabs = tabs.filter((tab) => !nextPinned.has(tab.path));
  return { tabs: [...pinnedTabs, ...unpinnedTabs], pinned: nextPinned };
}

const MAX_PINNED_READING_CHAINS = 20;

export interface PinnedReadingChain {
  readonly id: string;
  readonly title: string;
  readonly chain: Api.ReadingChain;
}

export interface PinnedReadingChainState {
  readonly items: readonly PinnedReadingChain[];
  readonly activeId: string | null;
}

export const EMPTY_PINNED_READING_CHAINS: PinnedReadingChainState = {
  items: [],
  activeId: null,
};

function fnv1a32(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function readingChainId(chain: Api.ReadingChain): string {
  const serialized = JSON.stringify(chain);
  const h1 = fnv1a32(serialized, 0x811c9dc5);
  const h2 = fnv1a32(serialized, 0x9e3779b1);
  return `rc:${serialized.length}:${h1.toString(36)}:${h2.toString(36)}`;
}

export function readingChainTitle(chain: Api.ReadingChain): string {
  const first = chain.slices[0];
  if (!first) return "";
  const label = first.label?.trim();
  const title = first.title.trim();
  if (label && title) return `${label} · ${title}`;
  return title || label || first.steps[0]?.symbol || "";
}

export function pinReadingChain(
  state: PinnedReadingChainState,
  chain: Api.ReadingChain,
): { readonly state: PinnedReadingChainState; readonly id: string; readonly added: boolean } {
  const id = readingChainId(chain);
  if (state.items.some((item) => item.id === id)) {
    return {
      state: state.activeId === id ? state : { items: state.items, activeId: id },
      id,
      added: false,
    };
  }
  const nextItem: PinnedReadingChain = {
    id,
    title: readingChainTitle(chain),
    chain,
  };
  const nextItems = [...state.items, nextItem].slice(-MAX_PINNED_READING_CHAINS);
  return {
    state: { items: nextItems, activeId: id },
    id,
    added: true,
  };
}

export function unpinReadingChain(
  state: PinnedReadingChainState,
  id: string,
): PinnedReadingChainState {
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return state;
  const remaining = state.items.filter((item) => item.id !== id);
  if (remaining.length === 0) return EMPTY_PINNED_READING_CHAINS;
  const activeId =
    state.activeId === id
      ? (remaining[index]?.id ?? remaining[index - 1]?.id ?? remaining[0]!.id)
      : state.activeId;
  return { items: remaining, activeId };
}

export function selectPinnedReadingChain(
  state: PinnedReadingChainState,
  id: string,
): PinnedReadingChainState {
  if (state.activeId === id || !state.items.some((item) => item.id === id)) return state;
  return { items: state.items, activeId: id };
}

export function activePinnedReadingChain(
  state: PinnedReadingChainState,
): PinnedReadingChain | null {
  if (state.items.length === 0) return null;
  return state.items.find((item) => item.id === state.activeId) ?? state.items[0] ?? null;
}

export function readingChainSliceKey(sliceIndex: number): string {
  return `slice:${sliceIndex}`;
}

export function readingChainStepKey(sliceIndex: number, pathIndices: readonly number[]): string {
  return `step:${sliceIndex}:${pathIndices.join(".")}`;
}

export function collectReadingChainBranchKeys(chain: Api.ReadingChain): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (
    sliceIndex: number,
    steps: readonly Api.ReadingChainStep[],
    prefix: readonly number[],
  ) => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const indices = [...prefix, i];
      if (step.children && step.children.length > 0) {
        keys.add(readingChainStepKey(sliceIndex, indices));
        visit(sliceIndex, step.children, indices);
      }
    }
  };
  for (let s = 0; s < chain.slices.length; s++) {
    keys.add(readingChainSliceKey(s));
    visit(s, chain.slices[s]!.steps, []);
  }
  return keys;
}

export interface ReadingChainStepMatch {
  readonly sliceIndex: number;
  readonly stepKey: string;
  readonly ancestorKeys: readonly string[];
}

export function findReadingChainStepMatch(
  chain: Api.ReadingChain,
  activePath: string,
  activeLine?: number,
  activeService?: string,
): ReadingChainStepMatch | null {
  if (!activePath) return null;
  let best: (ReadingChainStepMatch & { readonly score: number }) | null = null;
  const matchesPath = (stepPath: string, inheritedService: string | undefined) => {
    if (inheritedService && activeService && inheritedService !== activeService) {
      return false;
    }
    if (stepPath === activePath) return true;
    if (activeService && stepPath === `${activeService}/${activePath}`) return true;
    return false;
  };
  const visit = (
    sliceIndex: number,
    steps: readonly Api.ReadingChainStep[],
    prefix: readonly number[],
    ancestors: readonly string[],
    parentService: string | undefined,
  ) => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const service = step.service ?? parentService;
      const indices = [...prefix, i];
      const stepKey = readingChainStepKey(sliceIndex, indices);
      if (matchesPath(step.path, service)) {
        const score =
          activeLine === undefined
            ? 0
            : step.line === activeLine
              ? 0
              : step.line < activeLine
                ? (activeLine - step.line) * 2
                : (step.line - activeLine) * 2 + 1;
        if (!best || score < best.score) {
          best = { sliceIndex, stepKey, ancestorKeys: ancestors, score };
        }
      }
      if (step.children && step.children.length > 0) {
        visit(sliceIndex, step.children, indices, [...ancestors, stepKey], service);
      }
    }
  };
  for (let s = 0; s < chain.slices.length; s++) {
    visit(s, chain.slices[s]!.steps, [], [readingChainSliceKey(s)], undefined);
  }
  if (!best) return null;
  const { sliceIndex, stepKey, ancestorKeys } = best;
  return { sliceIndex, stepKey, ancestorKeys };
}

export interface ParsedLocationQuery {
  readonly text: string;
  readonly line: number | null;
  readonly column: number | null;
}

/** Parses IDEA-style `file.ts:42`, `file.ts:42:5`, `file.ts#L42`, or `file.ts on line 42`. */
export function parseLocationQuery(raw: string): ParsedLocationQuery {
  const trimmed = raw.trim();
  if (!trimmed) return { text: "", line: null, column: null };
  const colon = /^(.*?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (colon && colon[1]!.trim()) {
    const line = Number.parseInt(colon[2]!, 10);
    const column = colon[3] ? Number.parseInt(colon[3], 10) : null;
    if (line > 0)
      return { text: colon[1]!.trim(), line, column: column && column > 0 ? column : null };
  }
  const hash = /^(.*?)#L(\d+)(?:C(\d+))?$/i.exec(trimmed);
  if (hash && hash[1]!.trim()) {
    const line = Number.parseInt(hash[2]!, 10);
    const column = hash[3] ? Number.parseInt(hash[3], 10) : null;
    if (line > 0)
      return { text: hash[1]!.trim(), line, column: column && column > 0 ? column : null };
  }
  const phrase = /^(.*?)\s+on\s+line\s+(\d+)$/i.exec(trimmed);
  if (phrase && phrase[1]!.trim()) {
    const line = Number.parseInt(phrase[2]!, 10);
    if (line > 0) return { text: phrase[1]!.trim(), line, column: null };
  }
  return { text: trimmed, line: null, column: null };
}

export interface FuzzyTextMatch {
  readonly score: number;
  readonly indices: readonly number[];
}

function isMatchWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text.charCodeAt(index - 1);
  const curr = text.charCodeAt(index);
  if (prev === 95 || prev === 45 || prev === 46 || prev === 47 || prev === 36 || prev === 32) {
    return true;
  }
  return prev >= 97 && prev <= 122 && curr >= 65 && curr <= 90;
}

export function fuzzyMatchText(
  text: string,
  query: string,
  options?: { readonly wordAligned?: boolean },
): FuzzyTextMatch | null {
  const q = query.trim();
  if (!q) return { score: 0, indices: [] };
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const exactSub = lowerText.indexOf(lowerQuery);
  if (exactSub >= 0) {
    const indices = Array.from({ length: lowerQuery.length }, (_, i) => exactSub + i);
    const base =
      exactSub === 0
        ? text.startsWith(q)
          ? 900
          : 800
        : isMatchWordBoundary(text, exactSub)
          ? 600
          : 420;
    return { score: base - exactSub * 2 - text.length * 0.25, indices };
  }
  const indices: number[] = [];
  let pos = 0;
  let score = 0;
  let prev = -1;
  for (let i = 0; i < lowerQuery.length; i++) {
    const ch = lowerQuery[i]!;
    let found = -1;
    for (let j = pos; j < lowerText.length; j++) {
      if (lowerText[j] !== ch) continue;
      const contiguous = j === prev + 1;
      const boundary = isMatchWordBoundary(text, j);
      if (options?.wordAligned && !contiguous && !boundary) continue;
      if (found < 0 || boundary) {
        found = j;
        if (boundary) break;
      }
    }
    if (found < 0) return null;
    indices.push(found);
    if (found === prev + 1) score += 20;
    else if (isMatchWordBoundary(text, found)) score += 16;
    else score += 4;
    if (text[found] === q[i]) score += 2;
    prev = found;
    pos = found + 1;
  }
  return { score: score - text.length * 0.2, indices };
}

export interface FuzzyFileMatch {
  readonly path: string;
  readonly name: string;
  readonly dir: string;
  readonly nameIndices: readonly number[];
}

export function fuzzyFileMatches(
  paths: readonly string[],
  query: string,
  limit = 100,
): readonly FuzzyFileMatch[] {
  const hits = fuzzyFiles(paths, query).slice(0, limit);
  const trimmed = query.trim();
  return hits.map((path) => {
    const slash = path.lastIndexOf("/");
    const name = slash < 0 ? path : path.slice(slash + 1);
    const dir = slash < 0 ? "" : path.slice(0, slash);
    const nameIndices = trimmed ? (fuzzyMatchText(name, trimmed)?.indices ?? []) : [];
    return { path, name, dir, nameIndices };
  });
}

export interface DocumentFindOptions {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regex: boolean;
  readonly changedLines?: ReadonlySet<number> | null;
}

export interface DocumentMatch {
  readonly line: number;
  readonly from: number;
  readonly to: number;
}

export interface DocumentFindResult {
  readonly matches: readonly DocumentMatch[];
  readonly error: string | null;
  readonly capped: boolean;
}

const DOC_FIND_WORD_CHAR = /[\p{L}\d_$]/u;
const DOC_FIND_MAX_MATCHES = 5000;
const DOC_FIND_ESCAPE = /[.*+?^${}()|[\]\\]/g;

export function validateFindRegex(pattern: string): string | null {
  if (!pattern) return null;
  try {
    void new RegExp(pattern);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function findInDocumentMatches(
  lines: readonly string[],
  options: DocumentFindOptions,
): DocumentFindResult {
  const { query, caseSensitive, wholeWord, regex, changedLines } = options;
  if (!query) return { matches: [], error: null, capped: false };
  let pattern: RegExp;
  try {
    const source = regex
      ? wholeWord
        ? `\\b(?:${query})\\b`
        : query
      : query.replace(DOC_FIND_ESCAPE, "\\$&");
    pattern = new RegExp(source, caseSensitive ? "g" : "ig");
  } catch (error) {
    return {
      matches: [],
      error: error instanceof Error ? error.message : String(error),
      capped: false,
    };
  }
  const matches: DocumentMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    if (changedLines && !changedLines.has(lineNo)) continue;
    const text = lines[i]!;
    pattern.lastIndex = 0;
    let m = pattern.exec(text);
    while (m) {
      const value = m[0]!;
      if (value.length === 0) {
        pattern.lastIndex = m.index + 1;
        if (pattern.lastIndex > text.length) break;
        m = pattern.exec(text);
        continue;
      }
      const from = m.index;
      const to = from + value.length;
      const blocked =
        wholeWord &&
        !regex &&
        ((from > 0 && DOC_FIND_WORD_CHAR.test(text[from - 1]!)) ||
          (to < text.length && DOC_FIND_WORD_CHAR.test(text[to]!)));
      if (!blocked) {
        matches.push({ line: lineNo, from, to });
        if (matches.length >= DOC_FIND_MAX_MATCHES) {
          return { matches, error: null, capped: true };
        }
      }
      m = pattern.exec(text);
    }
  }
  return { matches, error: null, capped: false };
}

/** Returns minimal distinguishing parent directories for paths that share a basename. */
export function disambiguateFilePaths(paths: readonly string[]): ReadonlyMap<string, string> {
  const byName = new Map<string, Set<string>>();
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    const name = slash < 0 ? path : path.slice(slash + 1);
    let group = byName.get(name);
    if (!group) {
      group = new Set();
      byName.set(name, group);
    }
    group.add(path);
  }
  const result = new Map<string, string>();
  for (const [name, group] of byName) {
    if (group.size <= 1) continue;
    const labels = computeDisambiguatedLabels(group);
    for (const [path, label] of labels) {
      const dir = label.endsWith("/" + name) ? label.slice(0, -(name.length + 1)) : "";
      if (dir) result.set(path, dir);
    }
  }
  return result;
}

export function sharedFileNames(paths: readonly string[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    const name = slash < 0 ? path : path.slice(slash + 1);
    if (seen.has(name)) shared.add(name);
    else seen.add(name);
  }
  return shared;
}

export function collectProjectFileMasks(paths: readonly string[], limit = 8): readonly string[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    const name = slash < 0 ? path : path.slice(slash + 1);
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || dot >= name.length - 1) continue;
    const ext = name.slice(dot + 1).toLowerCase();
    if (ext.length > 10) continue;
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([ext]) => `*.${ext}`);
}

export function recordRecentWorkbenchFile(
  list: readonly string[],
  path: string,
  limit = 50,
): readonly string[] {
  if (!path) return list;
  if (list[0] === path) return list;
  return [path, ...list.filter((item) => item !== path)].slice(0, limit);
}

export function removeRecentWorkbenchFile(
  list: readonly string[],
  path: string,
): readonly string[] {
  if (!list.includes(path)) return list;
  return list.filter((item) => item !== path);
}

/**
 * IDEA preselects the previous file so ⌘E + Enter toggles between the last two files.
 * While filtering, rows stay in recency order and the best filename match is selected.
 */
export function initialRecentFileIndex(
  items: readonly { readonly path: string; readonly name: string }[],
  activePath: string | null,
  query: string,
): number {
  if (items.length === 0) return -1;
  const trimmed = query.trim();
  if (!trimmed) return items.length > 1 && items[0]!.path === activePath ? 1 : 0;
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < items.length; i++) {
    const score = fuzzyMatchText(items[i]!.name, trimmed)?.score ?? -Infinity;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export interface RecentWorkbenchLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly snippetStart: number;
  readonly snippet: readonly string[];
  readonly time: number;
}

export function recordRecentWorkbenchLocation(
  list: readonly RecentWorkbenchLocation[],
  entry: RecentWorkbenchLocation,
  limit = 40,
): readonly RecentWorkbenchLocation[] {
  const filtered = list.filter(
    (item) => !(item.path === entry.path && Math.abs(item.line - entry.line) <= 2),
  );
  return [entry, ...filtered].slice(0, limit);
}

export function dismissRecentWorkbenchLocation(
  list: readonly RecentWorkbenchLocation[],
  path: string,
  line: number,
): readonly RecentWorkbenchLocation[] {
  return list.filter((item) => !(item.path === path && item.line === line));
}

export function dedentSnippetLines(lines: readonly string[]): readonly string[] {
  let min = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    if (indent < min) min = indent;
  }
  if (!Number.isFinite(min) || min === 0) return lines;
  return lines.map((line) => line.slice(Math.min(min, line.length - line.trimStart().length)));
}

export function pushSearchQueryHistory(
  list: readonly string[],
  query: string,
  limit = 20,
): readonly string[] {
  const trimmed = query.trim();
  if (!trimmed) return list;
  if (list[0] === trimmed) return list;
  return [trimmed, ...list.filter((item) => item !== trimmed)].slice(0, limit);
}
