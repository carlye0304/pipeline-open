import {
  createThreadAgentsPresentation,
  nextWorkflowSelection,
  workflowMemberDetail,
  type SubagentRowPresentation,
  type SubagentRowTone,
  type WorkflowRailItem,
  type WorkflowRailTone,
} from "@t3tools/client-runtime/mobile-thread-agents-presentation";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export {
  nextWorkflowSelection,
  workflowMemberDetail,
  type SubagentRowPresentation,
  type SubagentRowTone,
  type WorkflowRailItem,
  type WorkflowRailTone,
};

function rowStatusLabel(
  status: OrchestrationV2Subagent["status"],
  resolve: MessageResolver,
): string {
  switch (status) {
    case "pending":
    case "running":
      return resolve(msg({ context: "agent status" })`Working`);
    case "waiting":
      return resolve(msg({ context: "agent status" })`Waiting`);
    case "idle":
      return resolve(msg({ context: "agent status" })`Idle`);
    case "completed":
      return resolve(msg({ context: "agent status" })`Completed`);
    case "failed":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "cancelled":
      return resolve(msg({ context: "agent status" })`Cancelled`);
    case "interrupted":
      return resolve(msg({ context: "agent status" })`Interrupted`);
  }
}

export const { resolveSubagentRowPresentation, workflowRail, workflowMemberMetadata } =
  createThreadAgentsPresentation<MessageResolver>(mSource, {
    subagentFallbackTitle: (resolve) => resolve(msg("Subagent")),
    statusLabel: rowStatusLabel,
    unphasedAgentsTitle: (hasPhases, resolve) =>
      hasPhases
        ? resolve(msg({ context: "group of agents outside any workflow phase" })`Other`)
        : resolve(msg("Agents")),
  });
