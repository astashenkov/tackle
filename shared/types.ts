// Types shared by the server and the browser client.

export type ID = string;

export type Role = 'admin' | 'member';
export type StatusCategory = 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';
/** 0 = no priority, 1 = urgent, 2 = high, 3 = medium, 4 = low (same scale as Linear). */
export type Priority = 0 | 1 | 2 | 3 | 4;
export type SprintState = 'planned' | 'active' | 'completed';

export interface Workspace {
  name: string;
}

export interface User {
  id: ID;
  email: string;
  name: string;
  /** Used for @mentions, e.g. "alex". Unique, lowercase. */
  handle: string;
  role: Role;
  color: string;
  active: boolean;
  createdAt: number;
}

export interface Project {
  id: ID;
  /** Short prefix for task identifiers, e.g. "WEB" → WEB-42. */
  key: string;
  name: string;
  description: string;
  color: string;
  position: number;
  archived: boolean;
  createdAt: number;
}

export interface Status {
  id: ID;
  name: string;
  category: StatusCategory;
  color: string;
  position: number;
}

export interface Label {
  id: ID;
  name: string;
  color: string;
}

export interface SprintStats {
  total: number;
  completed: number;
  points: number;
  completedPoints: number;
}

export interface Sprint {
  id: ID;
  projectId: ID;
  number: number;
  name: string;
  goal: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD, inclusive */
  endDate: string;
  state: SprintState;
  completedAt: number | null;
  /** Frozen numbers captured when the sprint was completed. */
  stats: SprintStats | null;
  createdAt: number;
}

export interface Task {
  id: ID;
  projectId: ID;
  /** Sequential number inside the project. 0 while an optimistic create is in flight. */
  number: number;
  title: string;
  description: string;
  statusId: ID;
  priority: Priority;
  assigneeId: ID | null;
  /** Who reviews the work before it is done. */
  reviewerId: ID | null;
  creatorId: ID | null;
  sprintId: ID | null;
  estimate: number | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  labelIds: ID[];
  /** Manual ordering inside a column/group. Lower comes first. */
  position: number;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
  /** When the task was moved to the archive: done and canceled tasks go there on the 1st of the next month. */
  archivedAt: number | null;
}

/** A file attached to a task. The file itself is served by GET /api/attachments/:id. */
export interface Attachment {
  id: ID;
  taskId: ID;
  uploaderId: ID | null;
  name: string;
  /** MIME type reported by the uploader's browser. */
  type: string;
  /** Size in bytes. */
  size: number;
  createdAt: number;
}

export interface Comment {
  id: ID;
  taskId: ID;
  authorId: ID | null;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export type ActivityKind =
  | 'created'
  | 'title'
  | 'description'
  | 'status'
  | 'priority'
  | 'assignee'
  | 'reviewer'
  | 'sprint'
  | 'estimate'
  | 'due'
  | 'labels'
  | 'attachments'
  | 'deleted'
  | 'restored'
  | 'archived';

export interface Activity {
  id: number;
  taskId: ID;
  actorId: ID | null;
  kind: ActivityKind;
  /** `from`/`to` values for field changes; label changes use `added`/`removed` with label ids, attachment changes with file names. */
  data: { from?: unknown; to?: unknown; added?: string[]; removed?: string[] };
  createdAt: number;
}

export type NotificationKind = 'assigned' | 'review' | 'comment' | 'mention' | 'status';

export interface Notification {
  id: number;
  taskId: ID;
  actorId: ID | null;
  kind: NotificationKind;
  data: { taskTitle?: string; taskRef?: string; excerpt?: string; statusId?: ID };
  createdAt: number;
  readAt: number | null;
}

/** Messages to a Telegram chat as Settings shows them. The bot token itself never leaves the server. */
export interface TelegramSettings {
  enabled: boolean;
  /** Last characters of the saved bot token, '' when none is saved. */
  tokenHint: string;
  /** A group, channel or user id ("-1001234567890") or a public "@channel". */
  chatId: string;
  /** Moving a task into one of these statuses posts a message. */
  statusIds: ID[];
  /** Language of the messages. */
  lang: 'en' | 'ru';
  /** Address Tackle is opened at, for links to tasks ('' leaves the links out). */
  appUrl: string;
}

/** A chat the Telegram bot has been added to or got a message in. */
export interface TelegramChat {
  id: string;
  title: string;
}

export interface Invite {
  token: string;
  kind: 'invite' | 'reset';
  role: Role;
  userId: ID | null;
  createdAt: number;
  expiresAt: number;
}

/** What a token may do: only read, or everything its owner can. */
export type TokenAccess = 'read' | 'full';

/** A personal API token as its owner sees it. The token itself is only shown when it is created. */
export interface ApiToken {
  id: ID;
  name: string;
  access: TokenAccess;
  /** Last characters of the token, to tell tokens apart. */
  hint: string;
  createdAt: number;
  /** null: never expires. */
  expiresAt: number | null;
  lastUsedAt: number | null;
}

export interface NewApiToken extends ApiToken {
  token: string;
}

export interface Snapshot {
  workspace: Workspace;
  me: User;
  users: User[];
  projects: Project[];
  statuses: Status[];
  labels: Label[];
  sprints: Sprint[];
  tasks: Task[];
  attachments: Attachment[];
  unread: number;
  serverTime: number;
  /** Largest file the server accepts, in bytes. */
  uploadLimit: number;
}

/**
 * A task as API tokens get it: besides the ids, everything it refers to is spelled out in the form
 * the API accepts back.
 */
export interface ApiTask extends Task {
  /** "WEB-42" */
  key: string;
  /** Project key. */
  project: string;
  status: string;
  /** Handles without the @. */
  assignee: string | null;
  reviewer: string | null;
  creator: string | null;
  sprint: string | null;
  labels: string[];
}

export interface ApiTaskDetails extends ApiTask {
  comments: (Comment & { author: string | null })[];
  attachments: Attachment[];
}

export interface ApiTaskList {
  tasks: ApiTask[];
  /** How many tasks match in total. */
  total: number;
  limit: number;
  offset: number;
}

/** Shape of a task patch accepted by PATCH /api/tasks/:id and POST /api/tasks/bulk. */
export interface TaskPatch {
  title?: string;
  description?: string;
  statusId?: ID;
  priority?: Priority;
  assigneeId?: ID | null;
  reviewerId?: ID | null;
  sprintId?: ID | null;
  estimate?: number | null;
  dueDate?: string | null;
  labelIds?: ID[];
  addLabelIds?: ID[];
  removeLabelIds?: ID[];
  position?: number;
}

export type ServerEvent =
  | { type: 'task.upsert'; data: Task }
  | { type: 'task.delete'; data: { id: ID } }
  | { type: 'project.upsert'; data: Project }
  | { type: 'project.delete'; data: { id: ID } }
  | { type: 'sprint.upsert'; data: Sprint }
  | { type: 'sprint.delete'; data: { id: ID } }
  | { type: 'label.upsert'; data: Label }
  | { type: 'label.delete'; data: { id: ID } }
  | { type: 'status.upsert'; data: Status }
  | { type: 'status.delete'; data: { id: ID } }
  | { type: 'user.upsert'; data: User }
  | { type: 'workspace.update'; data: Workspace }
  | { type: 'attachment.upsert'; data: Attachment }
  | { type: 'attachment.delete'; data: { id: ID } }
  | { type: 'timeline'; data: { taskId: ID } }
  | { type: 'notification'; data: Notification }
  | { type: 'notifications.read'; data: { ids: number[] | 'all' } }
  | { type: 'resync'; data: Record<string, never> };

export interface ApiError {
  error: string;
  message: string;
}
