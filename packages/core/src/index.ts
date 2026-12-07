import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

export const AXIOM_VERSION: string = pkg.version;

export { describeToolUse, oneLine } from "./activity.js";
export type {
  AttachThreadInput,
  Clock,
  CreateTaskInput,
  CreateTopicInput,
  CreateWorkItemInput,
  DeepPartial,
  EntryInput,
  ListNotificationsOptions,
  ListStewardMemoryOptions,
  ListTopicsFilter,
  StewardItemInput,
  StewardMemoryInput,
  StewardRunFinish,
  StewardRunInput,
  StewardWakeFinish,
  UpdateTaskInput,
  UpdateWorkItemInput,
} from "./axiom.js";
export { Axiom, OWNER_MEMORY_TEXT_MAX, STEWARD_CHECK_INTERVAL_MS } from "./axiom.js";
export * from "./constants.js";
export type { OpenOptions } from "./database.js";
export { defaultDatabasePath, migrate, openDatabase } from "./database.js";
export type { AxiomErrorCode } from "./errors.js";
export { AxiomError } from "./errors.js";
export type { FileFamily, FileKind } from "./file-kinds.js";
export { classifyFile, FILE_FAMILIES, familyLabel, familyOrder } from "./file-kinds.js";
export type { PermissionDestination, PermissionMode, PermissionUpdate } from "./permissions.js";
export {
  cleanSuggestions,
  describePermissionUpdate,
  PERMISSION_MODES,
  permissionUpdateSchema,
  updatesToApply,
} from "./permissions.js";
export type {
  LocalReviewTarget,
  RemotePlatformName,
  RemoteReviewTarget,
  ReviewPlatformName,
  ReviewRepo,
  ReviewTarget,
} from "./review-id.js";
export {
  parseReviewRepo,
  parseReviewTarget,
  reviewFilesUrl,
  reviewRepoLabel,
  reviewRepoOf,
  reviewWebUrl,
  validBranchName,
} from "./review-id.js";
export * as rules from "./rules.js";
export * from "./rules.js";
export * from "./schemas.js";
export * from "./steward.js";
export type * from "./types.js";
