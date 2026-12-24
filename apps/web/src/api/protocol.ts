import type { AgentMentionsParams } from "./bindings/AgentMentionsParams";
import type { AgentMentionsResult } from "./bindings/AgentMentionsResult";
import type { AgentOptionsParams } from "./bindings/AgentOptionsParams";
import type { AgentOptionsResult } from "./bindings/AgentOptionsResult";
import type { AgentsResult } from "./bindings/AgentsResult";
import type { AppInfo } from "./bindings/AppInfo";
import type { AuthenticateParams } from "./bindings/AuthenticateParams";
import type { AuthenticateResult } from "./bindings/AuthenticateResult";
import type { BadgeParams } from "./bindings/BadgeParams";
import type { DshBalance } from "./bindings/DshBalance";
import type { Empty } from "./bindings/Empty";
import type { FsFindParams } from "./bindings/FsFindParams";
import type { FsFindResult } from "./bindings/FsFindResult";
import type { FsListParams } from "./bindings/FsListParams";
import type { FsListResult } from "./bindings/FsListResult";
import type { GitDiffParams } from "./bindings/GitDiffParams";
import type { GitDiffResult } from "./bindings/GitDiffResult";
import type { GitStatusResult } from "./bindings/GitStatusResult";
import type { HelloParams } from "./bindings/HelloParams";
import type { NotifyParams } from "./bindings/NotifyParams";
import type { OpenExternalParams } from "./bindings/OpenExternalParams";
import type { OptionsResult } from "./bindings/OptionsResult";
import type { Prefs } from "./bindings/Prefs";
import type { PresenceParams } from "./bindings/PresenceParams";
import type { Project } from "./bindings/Project";
import type { ProjectAddParams } from "./bindings/ProjectAddParams";
import type { ProjectArchiveParams } from "./bindings/ProjectArchiveParams";
import type { ProjectArchiveResult } from "./bindings/ProjectArchiveResult";
import type { ProjectUpdateParams } from "./bindings/ProjectUpdateParams";
import type { ProjectsResult } from "./bindings/ProjectsResult";
import type { RewindFilesResult } from "./bindings/RewindFilesResult";
import type { SearchParams } from "./bindings/SearchParams";
import type { SearchResult } from "./bindings/SearchResult";
import type { ServerEvent } from "./bindings/ServerEvent";
import type { Settings } from "./bindings/Settings";
import type { SettingsUpdateParams } from "./bindings/SettingsUpdateParams";
import type { StorageSetParams } from "./bindings/StorageSetParams";
import type { StorageStatus } from "./bindings/StorageStatus";
import type { ThreadAcknowledgeFailureParams } from "./bindings/ThreadAcknowledgeFailureParams";
import type { ThreadForkParams } from "./bindings/ThreadForkParams";
import type { ThreadDeleteParams } from "./bindings/ThreadDeleteParams";
import type { ThreadDetachParams } from "./bindings/ThreadDetachParams";
import type { ThreadIdParams } from "./bindings/ThreadIdParams";
import type { ThreadTurnsResult } from "./bindings/ThreadTurnsResult";
import type { ThreadFindParams } from "./bindings/ThreadFindParams";
import type { ThreadFindResult } from "./bindings/ThreadFindResult";
import type { ThreadItemParams } from "./bindings/ThreadItemParams";
import type { ThreadItemResult } from "./bindings/ThreadItemResult";
import type { ThreadItemsParams } from "./bindings/ThreadItemsParams";
import type { ThreadItemsResult } from "./bindings/ThreadItemsResult";
import type { ThreadOpenParams } from "./bindings/ThreadOpenParams";
import type { ThreadOpenResult } from "./bindings/ThreadOpenResult";
import type { ThreadCancelSendParams } from "./bindings/ThreadCancelSendParams";
import type { ThreadCancelSendResult } from "./bindings/ThreadCancelSendResult";
import type { ThreadQueueCancelParams } from "./bindings/ThreadQueueCancelParams";
import type { ThreadQueueCancelResult } from "./bindings/ThreadQueueCancelResult";
import type { ThreadRawParams } from "./bindings/ThreadRawParams";
import type { ThreadRawResult } from "./bindings/ThreadRawResult";
import type { ThreadRespondParams } from "./bindings/ThreadRespondParams";
import type { ThreadResult } from "./bindings/ThreadResult";
import type { ThreadRewindFilesParams } from "./bindings/ThreadRewindFilesParams";
import type { ThreadRollbackParams } from "./bindings/ThreadRollbackParams";
import type { ThreadSideQuestionParams } from "./bindings/ThreadSideQuestionParams";
import type { ThreadSideQuestionResult } from "./bindings/ThreadSideQuestionResult";
import type { ThreadSendParams } from "./bindings/ThreadSendParams";
import type { ThreadSetOptionParams } from "./bindings/ThreadSetOptionParams";
import type { ThreadStartParams } from "./bindings/ThreadStartParams";
import type { ThreadUpdateParams } from "./bindings/ThreadUpdateParams";
import type { ThreadsListParams } from "./bindings/ThreadsListParams";
import type { ThreadsListResult } from "./bindings/ThreadsListResult";
import type { VisualizationParams } from "./bindings/VisualizationParams";
import type { VisualizationResult } from "./bindings/VisualizationResult";
import type { WorkspaceFileParams } from "./bindings/WorkspaceFileParams";
import type { WorkspaceFileResult } from "./bindings/WorkspaceFileResult";
import type { WorkspacePathParams } from "./bindings/WorkspacePathParams";
import type { WorktreesResult } from "./bindings/WorktreesResult";

export const PROTOCOL_VERSION = 1;

export type ScheduleSpec = {
  mode: "new" | "reuse" | "existing";
  target: string | null;
  id: string;
  name: string;
  agentId: "codex" | "deepseek";
  cwd: string;
  prompt: string;
  model: string;
  effort: string;
  kind: "once" | "daily" | "weekdays" | "weekly" | "interval";
  time: string;
  date: string;
  weekday: number;
  minutes: number;
};

export type Schedule = {
  spec: ScheduleSpec;
  next: number | null;
  runs: {
    at: number;
    threadId: string | null;
    external: boolean;
    status: "skipped" | "queued" | "starting" | "running" | "awaiting_input" | "completed" | "failed" | "interrupted";
    error: string | null;
  }[];
};

export type ScheduleChange =
  | { action: "create" | "edit"; spec: ScheduleSpec }
  | { action: "run" | "delete"; id: string }
  | { action: "toggle"; id: string; enabled: boolean };

export interface Methods {
  "schedules.list": [Empty, Schedule[]];
  "schedules.change": [ScheduleChange, Empty];
  "app.hello": [HelloParams, AppInfo];
  "app.ping": [Empty, Empty];
  "agents.computerPaths": [Empty, [string, string]];
  "agents.browserPaths": [Empty, [string, string, string]];
  "agents.dshBalance": [Empty, DshBalance];
  "agents.list": [Empty, AgentsResult];
  "agents.refresh": [Empty, AgentsResult];
  "agents.authenticate": [AuthenticateParams, AuthenticateResult];
  "agents.options": [AgentOptionsParams, AgentOptionsResult];
  "agents.mentions": [AgentMentionsParams, AgentMentionsResult];
  "projects.list": [Empty, ProjectsResult];
  "projects.add": [ProjectAddParams, Project];
  "projects.remove": [ProjectAddParams, Empty];
  "projects.archiveThreads": [ProjectArchiveParams, ProjectArchiveResult];
  "projects.update": [ProjectUpdateParams, Project];
  "threads.list": [ThreadsListParams, ThreadsListResult];
  "threads.active": [Empty, ThreadsListResult];
  "threads.open": [ThreadOpenParams, ThreadOpenResult];
  "threads.close": [ThreadIdParams, Empty];
  "threads.items": [ThreadItemsParams, ThreadItemsResult];
  "threads.item": [ThreadItemParams, ThreadItemResult];
  "threads.find": [ThreadFindParams, ThreadFindResult];
  "threads.start": [ThreadStartParams, ThreadResult];
  "threads.send": [ThreadSendParams, Empty];
  "threads.cancelSend": [ThreadCancelSendParams, ThreadCancelSendResult];
  "threads.cancelQueued": [ThreadQueueCancelParams, ThreadQueueCancelResult];
  "threads.fork": [ThreadForkParams, ThreadResult];
  "threads.interrupt": [ThreadIdParams, Empty];
  "threads.setOption": [ThreadSetOptionParams, OptionsResult];
  "threads.respond": [ThreadRespondParams, Empty];
  "threads.update": [ThreadUpdateParams, ThreadResult];
  "threads.acknowledgeFailure": [ThreadAcknowledgeFailureParams, ThreadResult];
  "threads.attach": [ThreadIdParams, Empty];
  "threads.detach": [ThreadDetachParams, Empty];
  "threads.deletePreview": [ThreadIdParams, string[]];
  "threads.delete": [ThreadDeleteParams, Empty];
  "threads.raw": [ThreadRawParams, ThreadRawResult];
  "threads.rollback": [ThreadRollbackParams, ThreadOpenResult];
  "threads.rewindFiles": [ThreadRewindFilesParams, RewindFilesResult];
  "threads.sideQuestion": [ThreadSideQuestionParams, ThreadSideQuestionResult];
  "threads.clearSideAnswers": [ThreadIdParams, Empty];
  "search.threads": [SearchParams, SearchResult];
  "fs.list": [FsListParams, FsListResult];
  "fs.find": [FsFindParams, FsFindResult];
  "workspace.gitStatus": [WorkspacePathParams, GitStatusResult];
  "workspace.gitDiff": [GitDiffParams, GitDiffResult];
  "workspace.readVisualization": [VisualizationParams, VisualizationResult];
  "workspace.readFile": [WorkspaceFileParams, WorkspaceFileResult];
  "workspace.worktrees": [WorkspacePathParams, WorktreesResult];
  "workspace.openExternal": [OpenExternalParams, Empty];
  "app.notify": [NotifyParams, Empty];
  "app.setBadge": [BadgeParams, Empty];
  "app.presence": [PresenceParams, Empty];
  "threads.turns": [ThreadIdParams, ThreadTurnsResult];
  "settings.get": [Empty, Settings];
  "settings.update": [SettingsUpdateParams, Settings];
  "prefs.get": [Empty, Prefs];
  "prefs.set": [Prefs, Empty];
  "storage.status": [Empty, StorageStatus];
  "storage.set": [StorageSetParams, StorageStatus];
  "storage.clearDiagnostics": [Empty, StorageStatus];
}

export type Method = keyof Methods;
export type Params<M extends Method> = Methods[M][0];
export type Result<M extends Method> = Methods[M][1];

export type ConnectionStatus = "connecting" | "open" | "closed";

export type StatusListener = (
  status: ConnectionStatus,
  detail: { info: AppInfo | null; reconnected: boolean },
) => void;

export class RpcFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** One connection to a Verre core, real or mocked. */
export interface Transport {
  request<M extends Method>(method: M, params: Params<M>, options?: { signal?: AbortSignal }): Promise<Result<M>>;
  onEvent(listener: (event: ServerEvent) => void): () => void;
  onStatus(listener: StatusListener): () => void;
  status(): ConnectionStatus;
  start(): void;
}

export interface AuthApi {
  session(): Promise<{ authenticated: boolean; remoteClient: boolean } | null>;
  local(token: string): Promise<{ ok: boolean; remoteClient?: boolean }>;
}
