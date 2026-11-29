/** Domain vocabulary shared by every layout. Mirrors @axiom/core's constants (kept local so the
 *  browser bundle does not depend on the Node-only core package). */

export const TOPIC_STATUSES = [
  "idle",
  "wip",
  "hitl",
  "monitoring",
  "blocked",
  "review",
  "done",
  "stale",
  "error",
] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export const TASK_STATUSES = ["to do", "wip", "blocked", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Relative effort, smallest first (01, Tasks). */
export const TASK_SIZES = ["XS", "S", "M", "L", "XL"] as const;
export type TaskSize = (typeof TASK_SIZES)[number];

/** Statuses of a ticket or epic that is not linked to Jira. */
export const WORK_ITEM_STATUSES = ["to do", "wip", "done"] as const;
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];

/** The colour class a work item status borrows from the topic statuses. */
export const WORK_ITEM_STATUS_CLASS: Record<string, string> = {
  "to do": "s-idle",
  wip: "s-wip",
  done: "s-done",
};

/** The colour class a task status borrows from the topic statuses (see styles/app.css). */
export const TASK_STATUS_CLASS: Record<TaskStatus, string> = {
  "to do": "s-idle",
  wip: "s-wip",
  blocked: "s-blocked",
  done: "s-done",
};

export const NOTIFICATION_KINDS = [
  "agent stopped",
  "agent asked",
  "monitor problem",
  "jira changed",
  "pr review",
  "stale prompt",
  "error",
  "steward urgent",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const ENTRY_KINDS = [
  "note",
  "decision",
  "finding",
  "verification",
  "owner input",
  "authorization",
  "next steps",
  "status change",
  "topic created",
  "thread event",
  "git event",
  "deploy event",
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
export type EntryAuthor = "owner" | "agent" | "axiom" | "steward";

export type Provider = "claude-code" | "t3";
export const PROVIDER_LABEL: Record<string, string> = { t3: "T3", "claude-code": "Claude Code" };

/** The tracker views and piles shown in the rail, in the order a topic is listed under them. */
export const VIEW_IDS = [
  "attention",
  "ongoing",
  "monitoring",
  "idle",
  "blocked",
  "stale",
  "done",
] as const;
export type ViewId = (typeof VIEW_IDS)[number];
export const MAIN_VIEWS: readonly ViewId[] = ["attention", "ongoing", "monitoring"];
export const PILES: readonly ViewId[] = ["idle", "blocked", "stale", "done"];

export const VIEW_STATUSES: Record<ViewId, readonly TopicStatus[]> = {
  attention: ["hitl", "error"],
  ongoing: ["wip"],
  monitoring: ["monitoring", "review"],
  idle: ["idle"],
  blocked: ["blocked"],
  stale: ["stale"],
  done: ["done"],
};

export const VIEW_LABEL: Record<ViewId | "all", string> = {
  all: "Everything",
  attention: "Requires attention",
  ongoing: "Ongoing",
  monitoring: "Under monitoring",
  idle: "Idle",
  blocked: "Blocked",
  stale: "Stale",
  done: "Done",
};

export const VIEW_DOT: Record<ViewId, string> = {
  attention: "s-hitl",
  ongoing: "s-wip",
  monitoring: "s-monitoring",
  idle: "s-idle",
  blocked: "s-blocked",
  stale: "s-stale",
  done: "s-done",
};

export function isViewId(v: string): v is ViewId {
  return (VIEW_IDS as readonly string[]).includes(v);
}

/** Notification kind to the status colour it borrows. */
export const NOTIF_STATUS: Record<NotificationKind, TopicStatus> = {
  "agent asked": "hitl",
  "agent stopped": "idle",
  "monitor problem": "hitl",
  "pr review": "review",
  error: "error",
  "stale prompt": "stale",
  "jira changed": "monitoring",
  "steward urgent": "hitl",
};

/** How the notifications list names a kind; a kind not listed shows as it is. */
export const NOTIF_LABEL: Partial<Record<NotificationKind, string>> = {
  "steward urgent": "Steward",
};

export const LINK_ORDER = ["project", "repository", "branch", "worktree", "pr", "spec", "artifact"];
export const LINK_LABEL: Record<string, string> = {
  project: "Project",
  repository: "Repository",
  branch: "Branch",
  worktree: "Worktree",
  pr: "Pull requests",
  spec: "Specs",
  artifact: "Artifacts",
};

/** What each status means, for lane subtitles and the topic overview. */
export const STATUS_MEANING: Record<TopicStatus, string> = {
  idle: "Nothing is happening",
  wip: "An agent is working",
  hitl: "Waiting for you",
  monitoring: "Waiting on something the agent watches",
  blocked: "Waiting on something the agent can't watch",
  review: "A PR is in review",
  done: "No actions left",
  stale: "You marked it stale",
  error: "The agent's thread hit an error",
};

/** The Console's status glyphs: the shape carries the meaning, colour is secondary. */
export const STATUS_GLYPH: Record<TopicStatus, string> = {
  idle: "○",
  wip: "●",
  hitl: "!",
  monitoring: "◎",
  blocked: "■",
  review: "◇",
  done: "✓",
  stale: "◌",
  error: "✕",
};
