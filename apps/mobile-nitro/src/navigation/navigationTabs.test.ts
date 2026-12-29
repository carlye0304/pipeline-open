import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_NAVIGATION_TAB_CAPACITY,
  enabledNavigationTabs,
  NAVIGATION_TAB_ORDER,
  overflowNavigationTabs,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigationTabs.ts";

describe("navigationTabs", () => {
  it("defaults to Chats, PRs, Issues in the bar with no overflow", () => {
    expect(resolveNavigationTabOrder(undefined)).toEqual(NAVIGATION_TAB_ORDER);
    expect(visibleNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual([
      "threads",
      "pullRequests",
      "issues",
    ]);
    expect(overflowNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual(
      [],
    );
  });

  it("completes partial or unknown saved orders without duplicates", () => {
    expect(resolveNavigationTabOrder(["issues", "unknown", "threads", "issues"])).toEqual([
      "issues",
      "threads",
      "pullRequests",
    ]);
  });

  it("toggles visibility and promotes overflow tabs into the bar when capacity is smaller", () => {
    const hidden = toggleNavigationTabVisibility([], "pullRequests");
    expect(resolveHiddenNavigationTabs(hidden)).toEqual(["pullRequests"]);
    expect(enabledNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual(["threads", "issues"]);
    expect(visibleNavigationTabs(NAVIGATION_TAB_ORDER, hidden, 2)).toEqual(["threads", "issues"]);
    expect(overflowNavigationTabs(NAVIGATION_TAB_ORDER, hidden, 2)).toEqual([]);
    expect(toggleNavigationTabVisibility(hidden, "pullRequests")).toEqual([]);
  });
});
