import type { Hono } from 'hono';
import { createApiToken, requireSession, type AppEnv } from '../auth';
import { toApiToken } from '../db';
import type { Ctx } from '../notify';
import { asBody, int, notFound, now, oneOf, str } from '../util';

/** Personal API tokens: everyone manages their own, from a signed-in browser. */
export function tokenRoutes(api: Hono<AppEnv>, { db }: Ctx) {
  api.get('/tokens', (c) => {
    requireSession(c);
    return c.json(db.all('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, rowid DESC', c.get('user').id).map(toApiToken));
  });

  api.post('/tokens', async (c) => {
    requireSession(c);
    const b = asBody(await c.req.json());
    const name = str(b.name, 'Name', { min: 1, max: 60 });
    const access = oneOf(b.access, 'access', ['read', 'full'] as const);
    // null has to be spelled out: a token that never expires shouldn't happen by omission.
    const days = b.expiresInDays === null ? null : int(b.expiresInDays, 'expiresInDays', 1, 3650);
    const token = createApiToken(db, c.get('user').id, { name, access, expiresAt: days === null ? null : now() + days * 86_400_000 });
    return c.json(token, 201);
  });

  api.delete('/tokens/:id', (c) => {
    requireSession(c);
    const { changes } = db.run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', c.req.param('id'), c.get('user').id);
    if (!changes) throw notFound('Token not found');
    return c.json({ ok: true });
  });
}
