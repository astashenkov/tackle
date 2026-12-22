import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApiTask, ApiTaskDetails, ApiTaskList, ApiToken, NewApiToken, Snapshot, Sprint, Task } from '../../shared/types';
import { createApp } from '../../server/app';
import { DB } from '../../server/db';

type App = ReturnType<typeof createApp>['app'];
type Res<T = any> = { status: number; data: T };

/** Talks to the API with a session cookie, a token, or neither. */
class Client {
  cookie = '';
  constructor(
    private app: App,
    private token = '',
  ) {}

  async req<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res<T>> {
    const res = await this.raw(method, path, body, headers);
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
  }
  raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.app.request(`/api${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }
  get = <T = any>(p: string) => this.req<T>('GET', p);
  post = <T = any>(p: string, b: unknown = {}) => this.req<T>('POST', p, b);
  patch = <T = any>(p: string, b: unknown) => this.req<T>('PATCH', p, b);
  del = <T = any>(p: string) => this.req<T>('DELETE', p);
}

let app: App;
let db: DB;
let hub: ReturnType<typeof createApp>['hub'];
let admin: Client;
let snap: Snapshot;
let filesDir: string;

beforeEach(async () => {
  db = new DB(':memory:');
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tackle-files-'));
  ({ app, hub } = createApp({ db, attachmentsDir: filesDir }));
  admin = new Client(app);
  await admin.post('/setup', { workspaceName: 'Acme', name: 'Alex Admin', email: 'alex@example.com', password: 'password123', projectName: 'Web app', projectKey: 'web' });
  snap = (await admin.get<Snapshot>('/sync')).data;
});

afterEach(() => fs.rmSync(filesDir, { recursive: true, force: true }));

async function invite(name: string, email: string): Promise<Client> {
  const inv = await admin.post('/invites', { role: 'member' });
  const c = new Client(app);
  assert.equal((await c.post('/join', { token: inv.data.token, name, email, password: 'password123' })).status, 201);
  return c;
}

/** Creates a token for the signed-in client and returns it with a client that uses it. */
async function withToken(owner: Client, access: 'read' | 'full' = 'full', expiresInDays: number | null = null) {
  const res = await owner.post<NewApiToken>('/tokens', { name: 'Script', access, expiresInDays });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return { ...res.data, api: new Client(app, res.data.token) };
}

describe('api tokens', () => {
  test('a token signs in as its owner', async () => {
    const mira = await invite('Mira Lee', 'mira@example.com');
    const { token, api } = await withToken(mira);
    assert.match(token, /^tackle_[\w-]{32}$/);
    const task = await api.post('/tasks', { projectId: snap.projects[0].id, title: 'From a script' });
    assert.equal(task.status, 201);
    const people = (await admin.get<Snapshot>('/sync')).data.users;
    assert.equal(task.data.creatorId, people.find((u) => u.handle === 'mira')!.id);
  });

  test('the token itself is shown once and never stored', async () => {
    const { token, id } = await withToken(admin, 'read', 30);
    const { data } = await admin.get<ApiToken[]>('/tokens');
    assert.equal(data.length, 1);
    assert.deepEqual(
      { id: data[0].id, name: data[0].name, access: data[0].access, hint: data[0].hint, lastUsedAt: data[0].lastUsedAt },
      { id, name: 'Script', access: 'read', hint: token.slice(-4), lastUsedAt: null },
    );
    assert.equal(data[0].expiresAt! - data[0].createdAt, 30 * 86_400_000);
    assert.ok(!JSON.stringify(data).includes(token));
    assert.ok(!JSON.stringify(db.all('SELECT * FROM api_tokens')).includes(token));
  });

  test('validates what a token is created with', async () => {
    assert.equal((await admin.post('/tokens', { name: ' ', access: 'read', expiresInDays: 30 })).status, 400);
    assert.equal((await admin.post('/tokens', { name: 'A', access: 'root', expiresInDays: 30 })).status, 400);
    assert.equal((await admin.post('/tokens', { name: 'A', access: 'read', expiresInDays: 0 })).status, 400);
    // Never expiring has to be asked for, not left out by accident.
    assert.equal((await admin.post('/tokens', { name: 'A', access: 'read' })).status, 400);
  });

  test('remembers when a token was last used', async () => {
    const { api } = await withToken(admin);
    const before = Date.now();
    await api.get('/sync');
    const [row] = (await admin.get<ApiToken[]>('/tokens')).data;
    assert.ok(row.lastUsedAt! >= before);
  });

  test('a read-only token reads but changes nothing', async () => {
    const { api } = await withToken(admin, 'read');
    assert.equal((await api.get('/sync')).status, 200);
    const res = await api.post('/tasks', { projectId: snap.projects[0].id, title: 'Nope' });
    assert.equal(res.status, 403);
    assert.equal(res.data.error, 'read_only');
    assert.equal((await admin.get<Snapshot>('/sync')).data.tasks.length, 0);
  });

  test('revoking stops the token, and only its owner can revoke it', async () => {
    const mira = await invite('Mira Lee', 'mira@example.com');
    const { id, api } = await withToken(admin);
    assert.deepEqual((await mira.get('/tokens')).data, []);
    assert.equal((await mira.del(`/tokens/${id}`)).status, 404);
    assert.equal((await api.get('/sync')).status, 200);
    assert.equal((await admin.del(`/tokens/${id}`)).status, 200);
    const res = await api.get('/sync');
    assert.equal(res.status, 401);
    assert.equal(res.data.error, 'invalid_token');
  });

  test('an expired token stops working', async () => {
    const { api, id } = await withToken(admin, 'full', 30);
    assert.equal((await api.get('/sync')).status, 200);
    db.run('UPDATE api_tokens SET expires_at = ? WHERE id = ?', Date.now() - 1, id);
    assert.equal((await api.get('/sync')).status, 401);
  });

  test('a token keeps to its owner’s role', async () => {
    const { api } = await withToken(await invite('Mira Lee', 'mira@example.com'));
    assert.equal((await api.get('/export')).status, 403);
    assert.equal((await (await withToken(admin)).api.get('/export')).status, 200);
  });

  test('a token can’t manage access to the workspace', async () => {
    const { api, id } = await withToken(admin);
    const me = snap.me.id;
    for (const res of [
      await api.get('/tokens'),
      await api.post('/tokens', { name: 'More', access: 'full', expiresInDays: null }),
      await api.del(`/tokens/${id}`),
      await api.get('/invites'),
      await api.post('/invites', { role: 'admin' }),
      await api.del('/invites/whatever'),
      await api.post(`/users/${me}/reset`),
      await api.patch('/me', { currentPassword: 'password123', newPassword: 'password456' }),
    ]) {
      assert.equal(res.status, 403);
      assert.equal(res.data.error, 'session_required');
    }
    assert.equal((await api.patch('/me', { name: 'Alex A.' })).status, 200);
  });

  test('deactivating a member deletes their tokens for good', async () => {
    const { api } = await withToken(await invite('Mira Lee', 'mira@example.com'));
    const mira = (await admin.get<Snapshot>('/sync')).data.users.find((u) => u.handle === 'mira')!;
    await admin.patch(`/users/${mira.id}`, { active: false });
    assert.equal((await api.get('/sync')).status, 401);
    await admin.patch(`/users/${mira.id}`, { active: true });
    assert.equal((await api.get('/sync')).status, 401);
  });

  test('a password reset deletes the tokens', async () => {
    const { api } = await withToken(admin);
    const { data } = await admin.post(`/users/${snap.me.id}/reset`);
    assert.equal((await api.get('/sync')).status, 200);
    assert.equal((await new Client(app).post('/reset', { token: data.token, password: 'password456' })).status, 200);
    assert.equal((await api.get('/sync')).status, 401);
  });

  test('someone else’s bearer token doesn’t get in the way of a session', async () => {
    // A sign-in proxy in front of Tackle may add its own Authorization header.
    const foreign = { authorization: 'Bearer eyJhbGciOi.from.proxy' };
    assert.equal((await admin.req('GET', '/sync', undefined, foreign)).status, 200);
    assert.equal((await new Client(app).req('GET', '/sync', undefined, foreign)).status, 401);
    // But a Tackle token that doesn't work is an error even in a signed-in browser.
    assert.equal((await admin.req('GET', '/sync', undefined, { authorization: 'Bearer tackle_nope' })).status, 401);
  });

  test('an event stream ends once its token is revoked', { timeout: 5000 }, async () => {
    const { api, id } = await withToken(admin);
    const res = await api.raw('GET', '/events');
    assert.equal(res.status, 200);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value!, /ready/);
    await admin.post('/tasks', { projectId: snap.projects[0].id, title: 'Before' });
    assert.match((await reader.read()).value!, /Before/);
    await admin.del(`/tokens/${id}`);
    await admin.post('/tasks', { projectId: snap.projects[0].id, title: 'After' });
    let rest = '';
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += r.value;
    assert.doesNotMatch(rest, /After/);
    assert.equal(hub.size, 0);
  });
});

describe('working with tasks by name', () => {
  let api: Client;
  /** Keys of the tasks a filter finds, sorted. */
  const find = async (query: string) => {
    const res = await api.get<ApiTaskList>(`/tasks?${query}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data.tasks.map((t) => t.key).sort();
  };
  const create = async (body: Record<string, unknown>) => {
    const res = await api.post<ApiTask>('/tasks', { project: 'WEB', ...body });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data;
  };

  beforeEach(async () => {
    await invite('Mira Lee', 'mira@example.com');
    ({ api } = await withToken(admin));
  });

  test('says who the token belongs to and what the workspace has', async () => {
    assert.equal((await api.get('/me')).data.handle, 'alex');
    const { data } = await api.get('/workspace');
    assert.equal(data.name, 'Acme');
    assert.deepEqual(data.projects.map((p: any) => p.key), ['WEB']);
    assert.deepEqual(data.users.map((u: any) => u.handle), ['alex', 'mira']);
    assert.equal(data.statuses.length, 6);
    assert.ok(Array.isArray(data.labels) && Array.isArray(data.sprints));
    assert.equal(data.tasks, undefined);
  });

  test('creates a task from names and answers with names', async () => {
    const task = await create({ project: 'web', title: 'Login', status: 'in progress', assignee: '@Mira', reviewer: 'me', labels: ['bug'] });
    assert.equal(task.key, 'WEB-1');
    assert.equal(task.project, 'WEB');
    assert.equal(task.status, 'In Progress');
    assert.equal(task.assignee, 'mira');
    assert.equal(task.reviewer, 'alex');
    assert.equal(task.creator, 'alex');
    assert.equal(task.sprint, null);
    assert.deepEqual(task.labels, ['Bug']);
    assert.equal(task.statusId, snap.statuses.find((s) => s.name === 'In Progress')!.id);
  });

  test('what is read can be written back', async () => {
    const { status, assignee, reviewer, sprint, labels } = await create({ title: 'A', assignee: 'mira', labels: ['Bug'] });
    const res = await api.patch<ApiTask>('/tasks/WEB-1', { status, assignee, reviewer, sprint, labels });
    assert.equal(res.status, 200);
    assert.equal(res.data.assignee, 'mira');
    assert.deepEqual(res.data.labels, ['Bug']);
  });

  test('the site gets plain tasks, as before', async () => {
    const res = await admin.post<Task>('/tasks', { projectId: snap.projects[0].id, title: 'A' });
    assert.equal('key' in res.data, false);
    assert.equal('key' in (await admin.patch(`/tasks/${res.data.id}`, { title: 'B' })).data, false);
  });

  test('a task key works wherever a task is expected', async () => {
    const task = await create({ title: 'A' });
    assert.equal((await api.patch<ApiTask>('/tasks/web-1', { status: 'Done', assignee: null })).data.status, 'Done');
    assert.equal((await api.post('/tasks/WEB-1/comments', { body: 'Shipped' })).status, 201);
    assert.equal((await api.get('/tasks/WEB-1/timeline')).data.comments.length, 1);
    const upload = await api.raw('POST', '/tasks/WEB-1/attachments?name=log.json', { ok: true });
    assert.equal(upload.status, 201);
    assert.equal((await upload.json()).taskId, task.id);
    assert.equal((await api.post('/tasks/archive', { ids: ['WEB-1'] })).data[0].key, 'WEB-1');
    assert.equal((await api.post('/tasks/delete', { ids: ['WEB-1'] })).data.deleted, 1);
    assert.equal((await api.get('/tasks/WEB-1')).status, 404);
    assert.equal((await api.post('/tasks/restore', { ids: ['WEB-1'] })).data.restored, 1);
    assert.equal((await api.get('/tasks/WEB-1')).status, 200);
  });

  test('a key nobody has is not found', async () => {
    assert.equal((await api.get('/tasks/WEB-404')).status, 404);
    assert.equal((await api.patch('/tasks/WEB-404', { status: 'Done' })).status, 404);
    assert.equal((await api.post('/tasks/delete', { ids: ['WEB-404'] })).status, 404);
  });

  test('reads one task with its comments and files', async () => {
    const task = await create({ title: 'A', description: 'Text' });
    await api.post('/tasks/WEB-1/comments', { body: 'First' });
    await api.raw('POST', '/tasks/WEB-1/attachments?name=log.json', {});
    for (const ref of ['WEB-1', task.id]) {
      const { data } = await api.get<ApiTaskDetails>(`/tasks/${ref}`);
      assert.equal(data.description, 'Text');
      assert.deepEqual(data.comments.map((x) => [x.author, x.body]), [['alex', 'First']]);
      assert.deepEqual(data.attachments.map((a) => a.name), ['log.json']);
    }
  });

  test('finds sprints by name and the active one', async () => {
    const sprint = await api.post<Sprint>('/sprints', { project: 'WEB', name: 'Release 1', startDate: '2026-01-01', endDate: '2026-01-14' });
    assert.equal(sprint.status, 201, JSON.stringify(sprint.data));
    await create({ title: 'Planned', sprint: 'release 1' });
    await create({ title: 'Backlog' });
    assert.equal((await api.patch('/tasks/WEB-2', { sprint: 'active' })).status, 400);
    assert.deepEqual(await find('sprint=active'), []);
    await api.post(`/sprints/${sprint.data.id}/start`);
    assert.deepEqual(await find('sprint=active'), ['WEB-1']);
    assert.deepEqual(await find('sprint=Release%201'), ['WEB-1']);
    assert.deepEqual(await find('sprint=none'), ['WEB-2']);
    assert.equal((await api.patch<ApiTask>('/tasks/WEB-2', { sprint: 'active' })).data.sprint, 'Release 1');
  });

  test('sprint names belong to their project', async () => {
    const dates = { startDate: '2026-01-01', endDate: '2026-01-14' };
    await api.post('/projects', { key: 'OPS', name: 'Operations' });
    await api.post('/sprints', { project: 'WEB', name: 'Sprint 1', ...dates });
    const ops = await api.post<Sprint>('/sprints', { project: 'OPS', name: 'Sprint 1', ...dates });
    await create({ title: 'W' });
    await create({ title: 'O', project: 'OPS' });
    const res = await api.post<ApiTask[]>('/tasks/bulk', { ids: ['WEB-1', 'OPS-1'], patch: { sprint: 'Sprint 1', addLabels: ['Bug'] } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data[1].sprintId, ops.data.id);
    assert.deepEqual(await find('sprint=Sprint%201'), ['OPS-1', 'WEB-1']);
    assert.deepEqual(await find('sprint=Sprint%201&project=OPS'), ['OPS-1']);
    await api.post('/tasks/bulk', { ids: ['WEB-1'], patch: { removeLabels: ['Bug'] } });
    assert.deepEqual(await find('label=Bug'), ['OPS-1']);
  });

  test('filters the list', async () => {
    await api.post('/projects', { key: 'OPS', name: 'Operations' });
    await create({ title: 'Fix login', status: 'Todo', assignee: 'me', priority: 1, labels: ['Bug'] });
    await create({ title: 'Write docs', status: 'In Progress', assignee: 'mira', reviewer: 'me', description: 'About the LOGIN page' });
    await create({ title: 'Backups', project: 'OPS', status: 'Done' });
    assert.deepEqual(await find(''), ['OPS-1', 'WEB-1', 'WEB-2']);
    assert.deepEqual(await find('project=ops'), ['OPS-1']);
    assert.deepEqual(await find('status=todo'), ['WEB-1']);
    assert.deepEqual(await find('status=Todo&status=Done'), ['OPS-1', 'WEB-1']);
    assert.deepEqual(await find('assignee=me'), ['WEB-1']);
    assert.deepEqual(await find('assignee=@mira&status=In%20Progress'), ['WEB-2']);
    assert.deepEqual(await find('assignee=none'), ['OPS-1']);
    assert.deepEqual(await find('reviewer=me'), ['WEB-2']);
    assert.deepEqual(await find('label=bug'), ['WEB-1']);
    assert.deepEqual(await find('priority=1'), ['WEB-1']);
    assert.deepEqual(await find('q=login'), ['WEB-1', 'WEB-2']);
    assert.deepEqual(await find('archived=true'), []);
    await api.post('/tasks/archive', { ids: ['OPS-1'] });
    assert.deepEqual(await find('archived=true'), ['OPS-1']);
    assert.deepEqual(await find('archived=false'), ['WEB-1', 'WEB-2']);
  });

  test('lists newest tasks first, page by page', async () => {
    for (const title of ['A', 'B', 'C']) await create({ title });
    const first = (await api.get<ApiTaskList>('/tasks?limit=2')).data;
    assert.deepEqual(first.tasks.map((t) => t.title), ['C', 'B']);
    assert.deepEqual([first.total, first.limit, first.offset], [3, 2, 0]);
    const second = (await api.get<ApiTaskList>('/tasks?limit=2&offset=2')).data;
    assert.deepEqual(second.tasks.map((t) => t.title), ['A']);
    assert.equal((await api.get('/tasks?limit=0')).status, 400);
    assert.equal((await api.get('/tasks?limit=abc')).status, 400);
  });

  test('a mistyped filter is an error, not the whole list', async () => {
    for (const query of ['asignee=me', 'status=Nope', 'assignee=nobody', 'priority=9', 'archived=maybe']) {
      const res = await api.get(`/tasks?${query}`);
      assert.equal(res.status, 400, query);
    }
  });

  test('names match in Cyrillic in any case', async () => {
    await admin.post('/statuses', { name: 'Ждёт ответа', category: 'started', color: '#112233' });
    assert.equal((await create({ title: 'A', status: 'ЖДЁТ ОТВЕТА' })).status, 'Ждёт ответа');
    // й typed as и + combining breve, as macOS may do.
    await admin.post('/labels', { name: 'Срочный', color: '#112233' });
    assert.deepEqual((await create({ title: 'B', labels: ['срочный'.normalize('NFD')] })).labels, ['Срочный']);
  });

  test('a task can’t be moved to another project, and says so', async () => {
    await api.post('/projects', { key: 'OPS', name: 'Operations' });
    await create({ title: 'A' });
    assert.equal((await api.patch('/tasks/WEB-1', { project: 'OPS' })).status, 400);
    assert.equal((await api.patch('/tasks/WEB-1', { project: 'WEB', title: 'B' })).status, 200);
  });

  test('an ambiguous name is an error that says so', async () => {
    await admin.post('/statuses', { name: 'todo', category: 'unstarted', color: '#112233' });
    const res = await api.post('/tasks', { project: 'WEB', title: 'A', status: 'Todo' });
    assert.equal(res.status, 400);
    assert.equal(res.data.error, 'ambiguous');
    assert.equal((await create({ title: 'A', statusId: snap.statuses.find((s) => s.name === 'Todo')!.id })).status, 'Todo');
  });

  test('refuses unclear requests', async () => {
    const statusId = snap.statuses[0].id;
    for (const body of [
      { title: 'A' },
      { project: 'NOPE', title: 'A' },
      { project: 'WEB', title: 'A', status: 'Todo', statusId },
      { project: 'WEB', title: 'A', status: null },
      { project: 'WEB', title: 'A', status: 5 },
      { project: 'WEB', title: 'A', labels: 'Bug' },
      { project: 'WEB', title: 'A', assignee: 'none' },
    ]) {
      const res = await api.post('/tasks', body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });
});
