import {
  latestThreadEnvironmentIds,
  linkedThreadDraftAction,
  PROMPT_LINK_PARAM_KEYS,
  promptLinkScratchEnvironmentId,
  promptLinkSearchFromParams,
  promptLinkSearchFromQuery,
  stepPendingPromptLink,
  withoutPromptLinkParams,
} from "@t3tools/client-runtime/mobile-prompt-link-model";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";

export {
  latestThreadEnvironmentIds,
  linkedThreadDraftAction,
  PROMPT_LINK_PARAM_KEYS,
  promptLinkScratchEnvironmentId,
  promptLinkSearchFromParams,
  promptLinkSearchFromQuery,
  stepPendingPromptLink,
  withoutPromptLinkParams,
};

export function promptLinkNotice(
  input: {
    readonly hiddenCharacters: number;
    readonly modelUnavailable?: boolean;
    readonly pullRequestUnavailable?: number | null;
  },
  resolve: MessageResolver = m,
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
