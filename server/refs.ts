import type { ApiTask, ID, Task, User } from '../shared/types';
import type { DB } from './db';
import { badRequest, HttpError, id, notFound } from './util';

/**
 * References the way people write them: "WEB-42", "In Review", "@alex". Everything here turns them
 * into ids before the usual validation (or ids into them), so the rest of the server only knows ids.
 */

type Row = { id: ID; name: string };

/** Case doesn't matter, and neither does how accents were typed. SQLite's NOCASE only knows ASCII. */
const fold = (s: string) => s.normalize('NFC').trim().toLowerCase();

const TASK_KEY = /^([a-z][a-z0-9]{1,5})-(\d{1,9})$/i;

/* ---------------------------------- tasks ---------------------------------- */

/** The id behind a task key. Anything that isn't a key is returned as an id, existing or not. */
export function taskId(db: DB, ref: string): ID {
  const key = TASK_KEY.exec(ref);
  if (!key || db.get('SELECT 1 FROM tasks WHERE id = ?', ref)) return ref;
  const row = db.get<{ id: ID }>(
    'SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.key = ? AND t.number = ?',
    key[1].toUpperCase(),
    Number(key[2]),
  );
  if (!row) throw notFound(`Task ${ref.toUpperCase()} not found`);
  return row.id;
}

/** A list of task ids and keys from a request body, as ids without repeats. */
export function taskIds(db: DB, value: unknown, max: number): ID[] {
  if (!Array.isArray(value) || value.length > max) throw badRequest(`ids must be a list of at most ${max} task keys or ids`);
  return [...new Set(value.map((v) => id(typeof v === 'string' ? taskId(db, v) : v, 'ids')))];
}

/* -------------------------------- everything else -------------------------------- */

function lookup(rows: Row[], ref: unknown, field: string): ID[] {
  if (typeof ref !== 'string') throw badRequest(`${field} must be a string`);
  if (rows.some((r) => r.id === ref)) return [ref];
  const found = rows.filter((r) => fold(r.name) === fold(ref));
  if (!found.length) throw badRequest(`Unknown ${field} "${ref}"`);
  return found.map((r) => r.id);
}

function one(ids: ID[], ref: unknown, field: string): ID {
  if (ids.length > 1) throw new HttpError(400, 'ambiguous', `More than one ${field} is called "${ref}", use its id instead`);
  return ids[0];
}

const projects = (db: DB) => db.all<Row>('SELECT id, key AS name FROM projects');
const statuses = (db: DB) => db.all<Row>('SELECT id, name FROM statuses');
const labels = (db: DB) => db.all<Row>('SELECT id, name FROM labels');

/** "me" is whoever is asking. A member whose handle is "me" is still "@me". */
function people(db: DB, me: User, ref: unknown, field: string): ID[] {
  if (ref === 'me') return [me.id];
  return lookup(db.all<Row>('SELECT id, handle AS name FROM users'), typeof ref === 'string' ? ref.trim().replace(/^@/, '') : ref, field);
}

/** Sprints of one project, or of all of them when there is no project. "active" is the running one. */
function sprints(db: DB, ref: unknown, projectId?: ID): ID[] {
  const rows = db
    .all<Row & { project_id: ID; state: string }>('SELECT id, name, project_id, state FROM sprints')
    .filter((s) => projectId === undefined || s.project_id === projectId);
  return ref === 'active' ? rows.filter((s) => s.state === 'active').map((s) => s.id) : lookup(rows, ref, 'sprint');
}

/**
 * Replaces the readable fields of a request body (`status: "In Review"`) with the id fields the
 * server works with (`statusId`). Sprint names are looked up in the task's project: pass it for an
 * existing task, a new one names it in the body.
 */
export function withIds(db: DB, me: User, body: Record<string, unknown>, projectId?: ID): Record<string, unknown> {
  const out = { ...body };
  const replace = (from: string, to: string, resolve: (ref: unknown) => unknown) => {
    if (out[from] === undefined) return;
    if (out[to] !== undefined) throw badRequest(`Send either ${from} or ${to}, not both`);
    out[to] = resolve(out[from]);
    delete out[from];
  };
  const orNull = (resolve: (ref: unknown) => ID) => (ref: unknown) => (ref === null ? null : resolve(ref));
  const each = (field: string) => (refs: unknown) => {
    if (!Array.isArray(refs)) throw badRequest(`${field} must be a list of names`);
    const rows = labels(db);
    return refs.map((ref) => one(lookup(rows, ref, 'label'), ref, 'label'));
  };

  replace('project', 'projectId', (ref) => one(lookup(projects(db), ref, 'project'), ref, 'project'));
  replace('status', 'statusId', (ref) => one(lookup(statuses(db), ref, 'status'), ref, 'status'));
  for (const field of ['assignee', 'reviewer']) {
    replace(field, `${field}Id`, orNull((ref) => one(people(db, me, ref, field), ref, field)));
  }
  replace('sprint', 'sprintId', orNull((ref) => {
    const found = sprints(db, ref, projectId ?? String(out.projectId));
    if (!found.length) throw badRequest('This project has no active sprint');
    return one(found, ref, 'sprint');
  }));
  replace('labels', 'labelIds', each('labels'));
  replace('addLabels', 'addLabelIds', each('addLabels'));
  replace('removeLabels', 'removeLabelIds', each('removeLabels'));
  return out;
}

/* ---------------------------------- filters ---------------------------------- */

const FILTERS = ['project', 'status', 'assignee', 'reviewer', 'sprint', 'label', 'priority', 'archived', 'q'] as const;

/**
 * Turns the query of a task list into a test for tasks. A filter given more than once matches any
 * of its values. Unknown filters and names are errors: a typo must not return every task.
 */
export function taskFilter(db: DB, me: User, query: Record<string, string[]>, other: readonly string[]): (t: Task, key: string) => boolean {
  const known: readonly string[] = [...FILTERS, ...other];
  for (const name of Object.keys(query)) if (!known.includes(name)) throw badRequest(`Unknown filter "${name}", use: ${known.join(', ')}`);

  const tests: ((t: Task, key: string) => boolean)[] = [];
  const ids = (name: string, resolve: (ref: string) => (ID | null)[]) => query[name] && new Set(query[name].flatMap(resolve));
  const orNone = (resolve: (ref: string) => ID[]) => (ref: string) => (ref === 'none' ? [null] : resolve(ref));

  const inProjects = ids('project', (ref) => lookup(projects(db), ref, 'project'));
  if (inProjects) tests.push((t) => inProjects.has(t.projectId));
  // Two statuses may share a name; for a filter that just means both.
  const inStatuses = ids('status', (ref) => lookup(statuses(db), ref, 'status'));
  if (inStatuses) tests.push((t) => inStatuses.has(t.statusId));
  const assignees = ids('assignee', orNone((ref) => people(db, me, ref, 'assignee')));
  if (assignees) tests.push((t) => assignees.has(t.assigneeId));
  const reviewers = ids('reviewer', orNone((ref) => people(db, me, ref, 'reviewer')));
  if (reviewers) tests.push((t) => reviewers.has(t.reviewerId));
  // Sprints of every project: with `project` given, the project test narrows them down.
  const inSprints = ids('sprint', orNone((ref) => sprints(db, ref)));
  if (inSprints) tests.push((t) => inSprints.has(t.sprintId));
  const withLabels = ids('label', (ref) => lookup(labels(db), ref, 'label'));
  if (withLabels) tests.push((t) => t.labelIds.some((l) => withLabels.has(l)));

  if (query.priority) {
    if (!query.priority.every((p) => /^[0-4]$/.test(p))) throw badRequest('priority must be a number from 0 to 4');
    const priorities = new Set(query.priority.map(Number));
    tests.push((t) => priorities.has(t.priority));
  }
  if (query.archived) {
    if (!query.archived.every((a) => a === 'true' || a === 'false')) throw badRequest('archived must be true or false');
    const archived = new Set(query.archived.map((a) => a === 'true'));
    tests.push((t) => archived.has(t.archivedAt !== null));
  }
  if (query.q) {
    const needles = query.q.map(fold);
    tests.push((t, key) => needles.some((n) => fold(t.title).includes(n) || fold(t.description).includes(n) || fold(key) === n));
  }
  return (t, key) => tests.every((matches) => matches(t, key));
}

/* -------------------------------- descriptions -------------------------------- */

/** Spells out what tasks refer to, in the same form requests accept. */
export function taskDescriber(db: DB): (t: Task) => ApiTask {
  const names = (rows: Row[]) => new Map(rows.map((r) => [r.id, r.name]));
  const projectKeys = names(projects(db));
  const statusNames = names(statuses(db));
  const labelNames = names(labels(db));
  const handles = names(db.all<Row>('SELECT id, handle AS name FROM users'));
  const sprintNames = names(db.all<Row>('SELECT id, name FROM sprints'));
  const optional = (map: Map<ID, string>, key: ID | null) => (key === null ? null : (map.get(key) ?? null));
  return (t) => ({
    ...t,
    key: `${projectKeys.get(t.projectId)}-${t.number}`,
    project: projectKeys.get(t.projectId)!,
    status: statusNames.get(t.statusId)!,
    assignee: optional(handles, t.assigneeId),
    reviewer: optional(handles, t.reviewerId),
    creator: optional(handles, t.creatorId),
    sprint: optional(sprintNames, t.sprintId),
    labels: t.labelIds.map((l) => labelNames.get(l)!),
  });
}
