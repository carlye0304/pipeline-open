import { mobileThemeUpdate } from "@t3tools/client-runtime/theme-editor";
import { getThemeColorsForAppearance, T3_CHAT_THEME } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import {
  createPreferencesFileWriter,
  decodePreferences,
  DEFAULT_PREFERENCES,
  encodePreferences,
  type Preferences,
  resolveAppearance,
} from "./preferences.logic.ts";

const T3_CHAT_DARK = getThemeColorsForAppearance(T3_CHAT_THEME, "dark")!;

describe("decodePreferences", () => {
  it("defaults a missing or unreadable file", () => {
    expect(DEFAULT_PREFERENCES.streamingHapticsEnabled).toBe(false);
    expect(DEFAULT_PREFERENCES.resizeImageAttachments).toBe(true);
    expect(decodePreferences(undefined)).toEqual(DEFAULT_PREFERENCES);
    expect(decodePreferences(JSON.stringify({})).streamingHapticsEnabled).toBe(false);
    expect(decodePreferences("{not json")).toEqual(DEFAULT_PREFERENCES);
    expect(decodePreferences("[1,2]")).toEqual(DEFAULT_PREFERENCES);
  });

  it("keeps valid fields and defaults invalid ones", () => {
    expect(
      decodePreferences(
        JSON.stringify({
          theme: "dark",
          followUpBehavior: "later",
          projectGroupingMode: "separate",
          toolCallVisibility: "zen",
          baseFontSize: 99,
          codeWordBreak: true,
          usageLimitsShowUsed: true,
        }),
      ),
    ).toEqual({
      ...DEFAULT_PREFERENCES,
      theme: "dark",
      followUpBehavior: "steer",
      projectGroupingMode: "separate",
      toolCallVisibility: "zen",
      baseFontSize: 22,
      codeWordBreak: true,
      usageLimitsShowUsed: true,
    });
  });

  it("round-trips what it writes", () => {
    const preferences = {
      language: "de",
      theme: "light",
      lightThemeId: "grove",
      darkThemeId: "custom:mine",
      customThemes: [
        { id: "mine", label: "Mine", appearance: "dark", colors: T3_CHAT_DARK, managed: true },
      ],
      toolCallVisibility: "hideSuccessful",
      fontId: "dm-sans",
      monoFontId: "meslo",
      baseFontSize: 18,
      codeFontSize: 14,
      codeWordBreak: true,
      terminalFontSize: 12.5,
      followUpBehavior: "queue",
      reviewDefaultSection: "latest-turn",
      composerEnterBehavior: "newline",
      projectGroupingMode: "repository_path",
      sidebarThreadGroupTint: true,
      threadListFilters: { environmentId: null, projectKey: "repo:github.com/t3/code" },
      threadSearchHistory: ["flaky deploy", "sidebar"],
      pullRequestListFilters: {
        environmentId: null,
        controls: { "": { state: "all", involvement: "authored", filters: {}, sort: "oldest" } },
      },
      pullRequestMergeMethod: "rebase",
      pullRequestNewestFirst: false,
      pullRequestSavedViews: [
        {
          id: "view-1",
          name: "Mine",
          environmentId: null,
          query: "label:bug",
          controls: { state: "open", involvement: "authored", filters: {}, sort: "updated" },
        },
      ],
      issueSavedViews: [
        {
          id: "view-2",
          name: "Assigned bugs",
          query: "",
          state: "open",
          involvement: "assigned",
          sort: "updated",
          labels: ["bug"],
          assignee: null,
        },
        {
          id: "view-3",
          name: "Project bugs",
          query: "",
          state: "open",
          involvement: "all",
          sort: "updated",
          labels: [],
          assignee: null,
          projectId: ProjectId.make("proj-1"),
          projectEnvironmentId: EnvironmentId.make("env-1"),
        },
      ],
      workingShelfEnabled: false,
      boringSidebarEnabled: true,
      foldBackgroundUpdates: true,
      labsWarningAccepted: true,
      useLastProjectForNewThreads: false,
      lastThreadProject: { environmentId: "env-1", projectId: "proj-1" },
      lastModelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "fable",
        options: [{ id: "effort", value: "max" }],
      },
      modelOptionMemory: { claudeAgent: { fable: [{ id: "effort", value: "max" }] } },
      navigationTabOrder: ["threads", "issues", "pullRequests", "usage"],
      hiddenNavigationTabs: ["usage"],
      threadSwipes: { full: "pin", secondary: "copy-thread" },
      threadRowLayout: {
        top: ["projectIcon", "title:truncate", "time"],
        middle: [],
        bottom: ["branch:compact", "spacer", "agents"],
        hidden: ["projectName", "environment:wide", "pullRequest", "issues", "subagents"],
        keep: [],
      },
      threadRowLayoutSetAt: "2026-11-30T10:00:00.000Z",
      threadListWorkingShelfExpanded: true,
      threadListCollapsedProjectFolders: ["repo:github.com/t3/code"],
      threadListToggledGroups: ["group-1", "settled:group-2"],
      threadListSnoozedShelfExpanded: true,
      threadListSettledShelfExpanded: false,
      connectOnboardingOptOutAccounts: ["user_1"],
      workflowQuestionKind: "approval",
      hostPressureDismissals: [
        {
          environmentId: "env-1",
          kind: "memory",
          since: null,
          until: 1_800_000_000_000,
        },
      ],
      dismissedStoreUpdate: "2.7.0",
      reviewPrompt: {
        startedAt: 1_750_000_000_000,
        finishedRunIds: ["run-1"],
        askedAt: null,
      },
      connectDevicesSeenThrough: { "env-1": 1_750_000_000_000 },
      microphones: [{ kind: "bluetooth", uid: "bt-1", name: "AirPods Pro" }, { kind: "builtIn" }],
      dictationEnabled: false,
      rawAudioEnabled: true,
      liveActivitiesEnabled: false,
      notificationsOnlyWhenNeeded: true,
      streamingHapticsEnabled: true,
      resizeImageAttachments: false,
      openThreadsAtLastUserMessage: true,
      usageLimitsShowUsed: true,
    } as const;
    expect(decodePreferences(encodePreferences(preferences))).toEqual(preferences);
  });
});

describe("theme writes", () => {
  const night = { id: "night", label: "Night", appearance: "dark", colors: T3_CHAT_DARK } as const;
  const initial: Preferences = {
    ...DEFAULT_PREFERENCES,
    customThemes: [night],
    lightThemeId: "grove",
    darkThemeId: "custom:night",
  };

  function failFirstWrites(count: number) {
    let current = initial;
    let file = encodePreferences(initial);
    const save = createPreferencesFileWriter(
      () => current,
      (next) => {
        current = next;
      },
      async (contents) => {
        if (count-- > 0) throw new Error("Disk full");
        file = contents;
      },
    );
    return { save, read: () => current, reload: () => decodePreferences(file) };
  }

  it("keeps the original theme on the next save when deletion and reimport both fail", async () => {
    const { save, read, reload } = failFirstWrites(2);
    const remove = save(mobileThemeUpdate(night, "remove"));
    expect(read().customThemes).toEqual([]);
    const replace = save(mobileThemeUpdate({ ...night, label: "New" }, "select"));
    const changeSize = save({ baseFontSize: 18 });

    await expect(remove).rejects.toThrow("Disk full");
    await expect(replace).rejects.toThrow("Disk full");
    await changeSize;
    expect(read()).toEqual({ ...initial, baseFontSize: 18 });
    expect(reload()).toEqual(read());
  });

  it("ignores a pick of a theme whose import failed", async () => {
    const { save, read, reload } = failFirstWrites(1);
    const add = save(mobileThemeUpdate({ ...night, id: "river", label: "River" }, "select"));
    const pick = save({ darkThemeId: "custom:river" });

    await expect(add).rejects.toThrow("Disk full");
    await pick;
    expect(read()).toEqual(initial);
    expect(reload()).toEqual(read());
  });

  it("keeps a deliberate default pick even when it matches the failed deletion's fallback", async () => {
    const { save, read, reload } = failFirstWrites(1);
    const remove = save(mobileThemeUpdate(night, "remove"));
    const pick = save({ lightThemeId: "t3-code", darkThemeId: "t3-code" });

    await expect(remove).rejects.toThrow("Disk full");
    await pick;
    expect(read()).toEqual({ ...initial, lightThemeId: "t3-code", darkThemeId: "t3-code" });
    expect(reload()).toEqual(read());
  });
});

describe("appearance helpers", () => {
  it("derives code and terminal sizes from baseFontSize when custom sizes are unset", () => {
    expect(
      resolveAppearance({
        baseFontSize: 16,
        codeFontSize: null,
        terminalFontSize: null,
        codeWordBreak: false,
      }),
    ).toEqual({
      baseFontSize: 16,
      codeFontSize: 12,
      terminalFontSize: 10.5,
      codeWordBreak: false,
      isCodeFontSizeCustom: false,
      isTerminalFontSizeCustom: false,
    });

    expect(
      resolveAppearance({
        baseFontSize: 20,
        codeFontSize: null,
        terminalFontSize: null,
        codeWordBreak: true,
      }),
    ).toEqual({
      baseFontSize: 20,
      codeFontSize: 15,
      terminalFontSize: 13,
      codeWordBreak: true,
      isCodeFontSizeCustom: false,
      isTerminalFontSizeCustom: false,
    });
  });
});
