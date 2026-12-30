import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EMPTY_PINNED_READING_CHAINS,
  dismissRecentWorkbenchLocation,
  pinReadingChain,
  pushSearchQueryHistory,
  recordRecentWorkbenchFile,
  recordRecentWorkbenchLocation,
  removeRecentWorkbenchFile,
  selectPinnedReadingChain,
  unpinReadingChain,
  type PinnedReadingChainState,
  type RecentWorkbenchLocation,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import type { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadingChain } from "@t3tools/contracts/pipelineReadingPath";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export interface ToolCallDiffTarget {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
  readonly filePath?: string | null;
  readonly line?: number | undefined;
}

export type DiffPanelSelection =
  | { kind: "branch"; baseRef: string | null }
  | { kind: "commit"; sha: string; baseRef: string | null };

export interface ReadingChainRevealRequest {
  readonly seq: number;
  readonly chainId: string;
}

const branch: DiffPanelSelection = { kind: "branch", baseRef: null };
const EMPTY_RECENT_FILES: readonly string[] = [];
const EMPTY_RECENT_LOCATIONS: readonly RecentWorkbenchLocation[] = [];
const EMPTY_SEARCH_HISTORY: readonly string[] = [];
let nextReadingChainRevealSeq = 0;

export type WorkbenchSearchHistoryKind = "findInFile" | "findInFiles" | "everywhere" | "fileMasks";

interface DiffPanelStoreState {
  byThreadKey: Record<string, DiffPanelSelection>;
  branchBaseRefByThreadKey: Record<string, string | null>;
  gitRepositoryPathByThreadKey: Record<string, string>;
  pinnedReadingChainsByThreadKey: Record<string, PinnedReadingChainState>;
  readingChainRevealByThreadKey: Record<string, ReadingChainRevealRequest>;
  recentFilesByWorkspaceKey: Record<string, readonly string[]>;
  recentLocationsByWorkspaceKey: Record<string, readonly RecentWorkbenchLocation[]>;
  searchHistoryByKind: Partial<Record<WorkbenchSearchHistoryKind, readonly string[]>>;
  selectGitScope: (ref: ScopedThreadRef, scope: "branch") => void;
  /** Records the checkout the commit came from; null is the thread's folder. */
  selectCommit: (ref: ScopedThreadRef, sha: string, repositoryPath: string | null) => void;
  selectGitRepository: (ref: ScopedThreadRef, repositoryPath: string | null) => void;
  pinReadingChain: (
    ref: ScopedThreadRef,
    chain: ReadingChain,
  ) => { readonly id: string; readonly seq: number; readonly added: boolean };
  selectPinnedReadingChain: (ref: ScopedThreadRef, chainId: string) => void;
  unpinReadingChain: (ref: ScopedThreadRef, chainId: string) => void;
  clearPinnedReadingChains: (ref: ScopedThreadRef) => void;
  dismissReadingChainReveal: (ref: ScopedThreadRef) => void;
  recordRecentFile: (workspaceKey: string, path: string) => void;
  removeRecentFile: (workspaceKey: string, path: string) => void;
  recordRecentLocation: (workspaceKey: string, location: RecentWorkbenchLocation) => void;
  dismissRecentLocation: (workspaceKey: string, path: string, line: number) => void;
  rememberSearchQuery: (kind: WorkbenchSearchHistoryKind, query: string) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function branchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  threadKey: string,
): string | null {
  const previous = state.byThreadKey[threadKey];
  return previous?.kind === "branch" || previous?.kind === "commit"
    ? previous.baseRef
    : (state.branchBaseRefByThreadKey[threadKey] ?? null);
}

function withGitRepositoryPath(
  byThreadKey: Record<string, string>,
  threadKey: string,
  repositoryPath: string | null,
): Record<string, string> {
  const { [threadKey]: _previous, ...rest } = byThreadKey;
  return repositoryPath === null ? rest : { ...rest, [threadKey]: repositoryPath };
}

function withPinnedReadingChains(
  byThreadKey: Record<string, PinnedReadingChainState>,
  threadKey: string,
  next: PinnedReadingChainState,
): Record<string, PinnedReadingChainState> {
  const { [threadKey]: _previous, ...rest } = byThreadKey;
  return next.items.length === 0 ? rest : { ...rest, [threadKey]: next };
}

export const useDiffPanelStore = create<DiffPanelStoreState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
      pinnedReadingChainsByThreadKey: {},
      readingChainRevealByThreadKey: {},
      recentFilesByWorkspaceKey: {},
      recentLocationsByWorkspaceKey: {},
      searchHistoryByKind: {},
      selectGitScope: (ref, kind) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [key]: { kind, baseRef: branchBaseRef(state, key) },
            },
          };
        }),
      selectCommit: (ref, sha, repositoryPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const baseRef = branchBaseRef(state, threadKey);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "commit", sha, baseRef },
            },
            branchBaseRefByThreadKey: { ...state.branchBaseRefByThreadKey, [threadKey]: baseRef },
            gitRepositoryPathByThreadKey: withGitRepositoryPath(
              state.gitRepositoryPathByThreadKey,
              threadKey,
              repositoryPath,
            ),
          };
        }),
      selectGitRepository: (ref, repositoryPath) =>
        set((state) => ({
          gitRepositoryPathByThreadKey: withGitRepositoryPath(
            state.gitRepositoryPathByThreadKey,
            scopedThreadKey(ref),
            repositoryPath,
          ),
        })),
      pinReadingChain: (ref, chain) => {
        const threadKey = scopedThreadKey(ref);
        let outcome = { id: "", seq: 0, added: false };
        set((state) => {
          const current =
            state.pinnedReadingChainsByThreadKey?.[threadKey] ?? EMPTY_PINNED_READING_CHAINS;
          const pinned = pinReadingChain(current, chain);
          const seq = ++nextReadingChainRevealSeq;
          outcome = { id: pinned.id, seq, added: pinned.added };
          return {
            pinnedReadingChainsByThreadKey: withPinnedReadingChains(
              state.pinnedReadingChainsByThreadKey ?? {},
              threadKey,
              pinned.state,
            ),
            readingChainRevealByThreadKey: {
              ...state.readingChainRevealByThreadKey,
              [threadKey]: { seq, chainId: pinned.id },
            },
          };
        });
        return outcome;
      },
      selectPinnedReadingChain: (ref, chainId) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const current =
            state.pinnedReadingChainsByThreadKey?.[threadKey] ?? EMPTY_PINNED_READING_CHAINS;
          const next = selectPinnedReadingChain(current, chainId);
          if (next === current) return state;
          return {
            pinnedReadingChainsByThreadKey: withPinnedReadingChains(
              state.pinnedReadingChainsByThreadKey ?? {},
              threadKey,
              next,
            ),
          };
        }),
      unpinReadingChain: (ref, chainId) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const current =
            state.pinnedReadingChainsByThreadKey?.[threadKey] ?? EMPTY_PINNED_READING_CHAINS;
          const next = unpinReadingChain(current, chainId);
          if (next === current) return state;
          const revealMap = state.readingChainRevealByThreadKey ?? {};
          const nextReveal =
            next.items.length === 0 && threadKey in revealMap
              ? (() => {
                  const { [threadKey]: _removed, ...rest } = revealMap;
                  return rest;
                })()
              : revealMap;
          return {
            pinnedReadingChainsByThreadKey: withPinnedReadingChains(
              state.pinnedReadingChainsByThreadKey ?? {},
              threadKey,
              next,
            ),
            readingChainRevealByThreadKey: nextReveal,
          };
        }),
      clearPinnedReadingChains: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const pinnedMap = state.pinnedReadingChainsByThreadKey ?? {};
          const revealMap = state.readingChainRevealByThreadKey ?? {};
          if (!(threadKey in pinnedMap) && !(threadKey in revealMap)) return state;
          const { [threadKey]: _removed, ...restPinned } = pinnedMap;
          const { [threadKey]: _removedReveal, ...restReveal } = revealMap;
          return {
            pinnedReadingChainsByThreadKey: restPinned,
            readingChainRevealByThreadKey: restReveal,
          };
        }),
      dismissReadingChainReveal: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const revealMap = state.readingChainRevealByThreadKey ?? {};
          if (!(threadKey in revealMap)) return state;
          const { [threadKey]: _removed, ...rest } = revealMap;
          return { readingChainRevealByThreadKey: rest };
        }),
      recordRecentFile: (workspaceKey, path) =>
        set((state) => {
          const map = state.recentFilesByWorkspaceKey ?? {};
          const current = map[workspaceKey] ?? EMPTY_RECENT_FILES;
          const next = recordRecentWorkbenchFile(current, path);
          if (next === current) return state;
          return {
            recentFilesByWorkspaceKey: { ...map, [workspaceKey]: next },
          };
        }),
      removeRecentFile: (workspaceKey, path) =>
        set((state) => {
          const map = state.recentFilesByWorkspaceKey ?? {};
          const current = map[workspaceKey] ?? EMPTY_RECENT_FILES;
          const next = removeRecentWorkbenchFile(current, path);
          if (next === current) return state;
          return {
            recentFilesByWorkspaceKey: { ...map, [workspaceKey]: next },
          };
        }),
      recordRecentLocation: (workspaceKey, location) =>
        set((state) => {
          const map = state.recentLocationsByWorkspaceKey ?? {};
          const current = map[workspaceKey] ?? EMPTY_RECENT_LOCATIONS;
          const next = recordRecentWorkbenchLocation(current, location);
          return {
            recentLocationsByWorkspaceKey: { ...map, [workspaceKey]: next },
          };
        }),
      dismissRecentLocation: (workspaceKey, path, line) =>
        set((state) => {
          const map = state.recentLocationsByWorkspaceKey ?? {};
          const current = map[workspaceKey] ?? EMPTY_RECENT_LOCATIONS;
          const next = dismissRecentWorkbenchLocation(current, path, line);
          if (next.length === current.length) return state;
          return {
            recentLocationsByWorkspaceKey: { ...map, [workspaceKey]: next },
          };
        }),
      rememberSearchQuery: (kind, query) =>
        set((state) => {
          const map = state.searchHistoryByKind ?? {};
          const current = map[kind] ?? EMPTY_SEARCH_HISTORY;
          const next = pushSearchQueryHistory(current, query);
          if (next === current) return state;
          return {
            searchHistoryByKind: { ...map, [kind]: next },
          };
        }),
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const pinnedMap = state.pinnedReadingChainsByThreadKey ?? {};
          const revealMap = state.readingChainRevealByThreadKey ?? {};
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.branchBaseRefByThreadKey) &&
            !(threadKey in state.gitRepositoryPathByThreadKey) &&
            !(threadKey in pinnedMap) &&
            !(threadKey in revealMap)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _removedBaseRef, ...branchBaseRefByThreadKey } =
            state.branchBaseRefByThreadKey;
          const { [threadKey]: _removedRepository, ...gitRepositoryPathByThreadKey } =
            state.gitRepositoryPathByThreadKey;
          const { [threadKey]: _removedChains, ...pinnedReadingChainsByThreadKey } = pinnedMap;
          const { [threadKey]: _removedReveal, ...readingChainRevealByThreadKey } = revealMap;
          return {
            byThreadKey,
            branchBaseRefByThreadKey,
            gitRepositoryPathByThreadKey,
            pinnedReadingChainsByThreadKey,
            readingChainRevealByThreadKey,
          };
        }),
    }),
    {
      name: "t3code:diff-panel-state:v1",
      version: 3,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: state.byThreadKey,
        branchBaseRefByThreadKey: state.branchBaseRefByThreadKey,
        gitRepositoryPathByThreadKey: state.gitRepositoryPathByThreadKey,
        pinnedReadingChainsByThreadKey: state.pinnedReadingChainsByThreadKey,
        recentFilesByWorkspaceKey: state.recentFilesByWorkspaceKey,
        searchHistoryByKind: state.searchHistoryByKind,
      }),
    },
  ),
);

export function selectThreadDiffPanelSelection(
  state: Pick<DiffPanelStoreState, "byThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelSelection {
  const selection = ref && state.byThreadKey[scopedThreadKey(ref)];
  return selection?.kind === "commit" || selection?.kind === "branch" ? selection : branch;
}

export function selectThreadBranchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? branchBaseRef(state, scopedThreadKey(ref)) : null;
}

export function selectThreadGitRepositoryPath(
  state: Pick<DiffPanelStoreState, "gitRepositoryPathByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? (state.gitRepositoryPathByThreadKey[scopedThreadKey(ref)] ?? null) : null;
}

export function selectThreadPinnedReadingChains(
  state: Pick<DiffPanelStoreState, "pinnedReadingChainsByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): PinnedReadingChainState {
  if (!ref) return EMPTY_PINNED_READING_CHAINS;
  return (
    state.pinnedReadingChainsByThreadKey?.[scopedThreadKey(ref)] ?? EMPTY_PINNED_READING_CHAINS
  );
}

export function selectThreadReadingChainReveal(
  state: Pick<DiffPanelStoreState, "readingChainRevealByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): ReadingChainRevealRequest | null {
  if (!ref) return null;
  return state.readingChainRevealByThreadKey?.[scopedThreadKey(ref)] ?? null;
}

export function selectWorkspaceRecentFiles(
  state: Pick<DiffPanelStoreState, "recentFilesByWorkspaceKey">,
  workspaceKey: string,
): readonly string[] {
  return state.recentFilesByWorkspaceKey?.[workspaceKey] ?? EMPTY_RECENT_FILES;
}

export function selectWorkspaceRecentLocations(
  state: Pick<DiffPanelStoreState, "recentLocationsByWorkspaceKey">,
  workspaceKey: string,
): readonly RecentWorkbenchLocation[] {
  return state.recentLocationsByWorkspaceKey?.[workspaceKey] ?? EMPTY_RECENT_LOCATIONS;
}

export function selectWorkbenchSearchHistory(
  state: Pick<DiffPanelStoreState, "searchHistoryByKind">,
  kind: WorkbenchSearchHistoryKind,
): readonly string[] {
  return state.searchHistoryByKind?.[kind] ?? EMPTY_SEARCH_HISTORY;
}
