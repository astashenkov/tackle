import type { Hono } from 'hono';
import type { ApiTaskDetails, ApiTaskList } from '../../shared/types';
import type { AppEnv } from '../auth';
import { loadAllTasks, loadTask, toAttachment, toComment } from '../db';
import type { Ctx } from '../notify';
import { taskDescriber, taskFilter, taskId } from '../refs';
import { int, notFound } from '../util';
import { directory, workspaceInfo } from './workspace';

const MAX_PAGE = 500;

/**
 * Reading in small pieces, for scripts. The site doesn't need these: it loads everything once
 * through /sync and filters in the browser.
 */
export function readRoutes(api: Hono<AppEnv>, ctx: Ctx) {
  const { db } = ctx;

  api.get('/me', (c) => c.json(c.get('user')));

  api.get('/workspace', (c) => c.json({ ...workspaceInfo(ctx), ...directory(db) }));

  api.get('/tasks', (c) => {
    const query = c.req.queries();
    const matches = taskFilter(db, c.get('user'), query, ['limit', 'offset']);
    // Number('') is 0, so an empty value is turned away like any other that isn't a number.
    const number = (name: string, fallback: number, min: number, max: number) => (query[name] ? int(Number(query[name][0] || NaN), name, min, max) : fallback);
    const limit = number('limit', 100, 1, MAX_PAGE);
    const offset = number('offset', 0, 0, Number.MAX_SAFE_INTEGER);

    const describe = taskDescriber(db);
    const found = loadAllTasks(db)
      .map(describe)
      .filter((t) => matches(t, t.key))
      .sort((a, b) => b.createdAt - a.createdAt || b.number - a.number || (a.id < b.id ? -1 : 1));
    const page: ApiTaskList = { tasks: found.slice(offset, offset + limit), total: found.length, limit, offset };
    return c.json(page);
  });

  api.get('/tasks/:id', (c) => {
    const task = loadTask(db, taskId(db, c.req.param('id')));
    if (!task) throw notFound('Task not found');
    const details: ApiTaskDetails = {
      ...taskDescriber(db)(task),
      comments: db
        .all('SELECT c.*, u.handle FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.task_id = ? ORDER BY c.created_at, c.rowid', task.id)
        .map((r) => ({ ...toComment(r), author: (r.handle as string | null) ?? null })),
      attachments: db.all('SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at', task.id).map(toAttachment),
    };
    return c.json(details);
  });
}
