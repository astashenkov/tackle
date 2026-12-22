import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ApiToken, NewApiToken, Snapshot } from '../../shared/types';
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

beforeEach(async () => {
  db = new DB(':memory:');
  ({ app, hub } = createApp({ db }));
  admin = new Client(app);
  await admin.post('/setup', { workspaceName: 'Acme', name: 'Alex Admin', email: 'alex@example.com', password: 'password123', projectName: 'Web app', projectKey: 'web' });
  snap = (await admin.get<Snapshot>('/sync')).data;
});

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
