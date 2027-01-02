import {
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { copySorted } from "@t3tools/shared/Array";
import { resolveSelectableModel } from "@t3tools/shared/model";
import type { M } from "gt-i18n";

import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentCardPreview,
} from "./state/subagentDisplay.ts";
import {
  isActiveSubagentStatus,
  promptTitle,
  type RuntimeSubagent,
  type SubagentWorkflowGroup,
} from "./state/subagentRuntime.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./state/threadExecution.ts";

export type SubagentRowTone = "needsYou" | "working" | "completed" | "failed" | "stopped";

export interface SubagentRowPresentation {
  readonly title: string;
  readonly detail: string | null;
  readonly statusLabel: string;
  readonly tone: SubagentRowTone;
  readonly live: boolean;
  readonly canOpenThread: boolean;
  /** The linked environment the task runs in, when it runs in one. */
  readonly runsOn: string | null;
}

export type WorkflowRailTone = Exclude<SubagentRowTone, "needsYou"> | "queued";

export interface WorkflowRailItem {
  readonly key: string;
  readonly title: string;
  readonly members: ReadonlyArray<RuntimeSubagent>;
  readonly completedCount: number;
  readonly tone: WorkflowRailTone;
}

export function orderAgentsSheetRows<T extends Pick<OrchestrationV2Subagent, "status">>(
  subagents: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return copySorted(
    subagents,
    (left, right) =>
      Number(isActiveSubagentStatus(right.status)) - Number(isActiveSubagentStatus(left.status)),
  );
}

function rowTone(status: OrchestrationV2Subagent["status"]): SubagentRowTone {
  if (isActiveSubagentStatus(status)) return "working";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "stopped";
}

function railTone(members: ReadonlyArray<RuntimeSubagent>): WorkflowRailTone {
  if (members.every((member) => member.status === "pending")) return "queued";
  if (members.some((member) => isActiveSubagentStatus(member.status) || member.status === "idle")) {
    return "working";
  }
  if (members.some((member) => member.status === "failed")) return "failed";
  return members.every((member) => member.status === "completed") ? "completed" : "stopped";
}

export function nextWorkflowSelection(
  rail: ReadonlyArray<WorkflowRailItem>,
  selected: string | null,
  tapped?: string,
): string | null {
  const open = rail.some((item) => item.key === selected) ? selected : null;
  if (tapped !== undefined) return tapped === open ? null : tapped;
  if (open !== null) return null;
  const filled = rail.filter((item) => item.members.length > 0);
  return (
    (
      filled.find((item) => item.tone === "working") ??
      filled.find((item) => item.tone === "failed") ??
      filled.at(-1)
    )?.key ?? null
  );
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function workflowMemberDetail(
  member: Pick<RuntimeSubagent, "status" | "progress" | "result" | "error">,
) {
  return {
    detail: subagentCardPreview(member),
    error: member.status === "failed" ? subagentCardDetail(member.error) : null,
  };
}

export interface ThreadAgentsPresentationMessages<Resolve> {
  readonly subagentFallbackTitle: (resolve: Resolve) => string;
  readonly statusLabel: (status: OrchestrationV2Subagent["status"], resolve: Resolve) => string;
  readonly unphasedAgentsTitle: (hasPhases: boolean, resolve: Resolve) => string;
}

export function createThreadAgentsPresentation<Resolve extends M>(
  defaultResolve: Resolve,
  messages: ThreadAgentsPresentationMessages<Resolve>,
) {
  function rowTitle(
    subagent: Pick<OrchestrationV2Subagent, "title" | "prompt">,
    resolve: Resolve,
  ): string {
    const title = subagent.title?.trim();
    if (title) return formatSubagentDisplayTitle(title);
    const prompt = subagent.prompt.trim();
    if (prompt.length === 0) return messages.subagentFallbackTitle(resolve);
    return promptTitle(prompt);
  }

  function resolveSubagentRowPresentation(
    subagent: Pick<
      OrchestrationV2Subagent,
      | "title"
      | "prompt"
      | "status"
      | "parked"
      | "progress"
      | "result"
      | "childThreadId"
      | "remoteChild"
    >,
    canOpenRemote = false,
    resolve: Resolve = defaultResolve,
  ): SubagentRowPresentation {
    const live = isActiveSubagentStatus(subagent.status);
    return {
      title: rowTitle(subagent, resolve),
      detail: subagentCardPreview(subagent),
      statusLabel: messages.statusLabel(orchestrationV2SubagentDisplayStatus(subagent), resolve),
      tone: rowTone(subagent.status),
      live,
      canOpenThread:
        subagent.childThreadId !== null || (subagent.remoteChild !== undefined && canOpenRemote),
      runsOn: subagent.remoteChild?.label ?? null,
    };
  }

  function workflowRail(
    group: SubagentWorkflowGroup,
    resolve: Resolve = defaultResolve,
  ): ReadonlyArray<WorkflowRailItem> {
    const items = group.phases.map((phase) => ({
      key: String(phase.index),
      title: phase.title,
      members: phase.members,
    }));
    if (group.unphasedMembers.length > 0) {
      items.push({
        key: "unphased",
        title: messages.unphasedAgentsTitle(items.length > 0, resolve),
        members: group.unphasedMembers,
      });
    }
    return items.map((item) => ({
      ...item,
      completedCount: item.members.filter((member) => member.status === "completed").length,
      tone: railTone(item.members),
    }));
  }

  function workflowMemberMetadata(
    member: Pick<RuntimeSubagent, "model" | "effort" | "speed">,
    provider: Pick<ServerProvider, "driver" | "models"> | undefined,
    resolve: Resolve = defaultResolve,
  ) {
    const model = member.model?.trim()
      ? resolveSubagentMetadata({ model: member.model, provider }, resolve).modelLabel
      : null;
    const slug = provider
      ? resolveSelectableModel(provider.driver, member.model, provider.models)
      : null;
    const effortChoice = provider?.models
      .find((candidate) => candidate.slug === slug)
      ?.capabilities?.optionDescriptors?.flatMap((descriptor) =>
        descriptor.type === "select" &&
        (descriptor.role === "reasoning" || REASONING_EFFORT_OPTION_IDS.includes(descriptor.id))
          ? descriptor.options
          : [],
      )
      .find((option) => option.id === member.effort);
    return {
      model,
      effort: member.effort ? (effortChoice?.label ?? capitalize(member.effort)) : null,
      speed: member.speed ? capitalize(member.speed) : null,
      fast: member.speed === "fast",
    };
  }

  return {
    resolveSubagentRowPresentation,
    workflowRail,
    workflowMemberMetadata,
  };
}
