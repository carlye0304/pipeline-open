import type { UsageProviderKind } from "@t3tools/contracts/usage";

import { useTheme } from "../../ui/theme.ts";

// Same values as apps/mobile's providerColors, so both apps chart alike.
export function useProviderColors(): Record<UsageProviderKind, string> {
  const dark = useTheme().appearance === "dark";
  return {
    claude: "#d97757",
    codex: dark ? "#e6e6e6" : "#3c3c43",
    grok: dark ? "#a1a1aa" : "#52525b",
    cursor: "#8b8b8b",
    opencode: "#5b9bbd",
    antigravity: "#8c7bd1",
    pi: "#4d9f8a",
    githubCopilot: "#be62bb",
    muse: "#0866ff",
  };
}
