import {
  latestThreadEnvironmentIds,
  linkedThreadDraftAction,
  promptLinkScratchEnvironmentId,
  promptLinkSearchFromParams,
  stepPendingPromptLink,
  withoutPromptLinkParams,
} from "@t3tools/client-runtime/mobile-prompt-link-model";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export {
  latestThreadEnvironmentIds,
  linkedThreadDraftAction,
  promptLinkScratchEnvironmentId,
  promptLinkSearchFromParams,
  stepPendingPromptLink,
  withoutPromptLinkParams,
};

export function promptLinkNotice(
  input: {
    readonly hiddenCharacters: number;
    readonly modelUnavailable?: boolean;
    readonly pullRequestUnavailable?: number | null;
  },
  resolve: MessageResolver,
): string {
  return [
    input.hiddenCharacters > 0
      ? resolve(
          msg(
            "This prompt had hidden characters, it may be malicious. They were removed. Read it before you send.",
          ),
        )
      : resolve(msg("This prompt came from a link. Read it before you send.")),
    input.modelUnavailable
      ? resolve(msg("The requested model is not available, so your default is used."))
      : null,
    input.pullRequestUnavailable != null
      ? resolve(
          msg`Pull request #${{ number: input.pullRequestUnavailable }} could not be loaded, so this task starts from your default branch.`,
        )
      : null,
  ]
    .filter((line) => line !== null)
    .join("\n\n");
}
