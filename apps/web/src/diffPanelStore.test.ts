import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  selectThreadDiffPanelSelection,
  selectThreadGitRepositoryPath,
  useDiffPanelStore,
} from "./diffPanelStore";

describe("diffPanelStore", () => {
  beforeEach(() => {
    useDiffPanelStore.setState(useDiffPanelStore.getInitialState(), true);
  });

  it("keeps a thread's Git repository from commit selection until cleared or removed", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const other = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("other") };
    const repository = (threadRef: typeof ref) =>
      selectThreadGitRepositoryPath(useDiffPanelStore.getState(), threadRef);
    const store = useDiffPanelStore.getState();

    store.selectCommit(ref, "abc123", "/work/web");
    expect(repository(ref)).toBe("/work/web");
    expect(repository(other)).toBeNull();
    store.selectCommit(ref, "def456", null);
    expect(repository(ref)).toBeNull();

    store.selectCommit(other, "abc123", "/work/api");
    store.removeThread(other);
    expect(repository(other)).toBeNull();
  });

  it("restores the thread's branch base after reviewing a commit and clears it on removal", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const store = useDiffPanelStore.getState();
    const selection = () => selectThreadDiffPanelSelection(useDiffPanelStore.getState(), ref);
    useDiffPanelStore.setState({
      branchBaseRefByThreadKey: { [scopedThreadKey(ref)]: "origin/dev" },
    });
    store.selectCommit(ref, "abc123", "/work/api");
    expect(selection()).toEqual({ kind: "commit", sha: "abc123", baseRef: "origin/dev" });
    store.selectGitScope(ref, "branch");
    expect(selection()).toEqual({ kind: "branch", baseRef: "origin/dev" });
    store.removeThread(ref);
    expect(selection()).toEqual({ kind: "branch", baseRef: null });
    expect(useDiffPanelStore.getState().branchBaseRefByThreadKey).toEqual({});
  });
});
