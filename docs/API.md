# API

Anything you can do in Tackle, a script can do too. The API speaks JSON over HTTP at `/api` on the address you open Tackle at.

## Getting access

Create a token in *Settings → API*. Choose what it may do (read only, or everything you can) and when it expires, and copy it: Tackle stores only a hash, so it can't show the token again.

Send the token with every request:

```bash
export TACKLE_URL=https://tackle.example.com
export TACKLE_TOKEN=tackle_…

curl -H "Authorization: Bearer $TACKLE_TOKEN" "$TACKLE_URL/api/me"
```

A token acts as you. It has your role, and what it changes shows up in the history under your name. Some things need a signed-in browser: managing tokens, changing your password, and invite and password reset links.

A token stops working when it expires, when you revoke it, when your account is deactivated and when your password is reset through a reset link.

Use HTTPS if Tackle is reachable from outside your network: over plain HTTP anyone on the way can read the token.

## Tasks

### List

```bash
curl -G -H "Authorization: Bearer $TACKLE_TOKEN" "$TACKLE_URL/api/tasks" \
  -d assignee=me --data-urlencode "status=In Progress"
```

```json
{
  "tasks": [
    {
      "key": "WEB-42",
      "title": "Fix the login page",
      "project": "WEB",
      "status": "In Progress",
      "assignee": "alex",
      "reviewer": null,
      "creator": "maria",
      "sprint": "Sprint 3",
      "labels": ["Bug"],
      "priority": 1,
      "estimate": 3,
      "dueDate": "2026-12-24",
      "…": "ids, description and timestamps"
    }
  ],
  "total": 1,
  "limit": 100,
  "offset": 0
}
```

| Filter | Values |
| --- | --- |
| `project` | Project key: `WEB` |
| `status` | Status name: `In Progress` |
| `assignee`, `reviewer` | Handle (`alex` or `@alex`), `me` or `none` |
| `sprint` | Sprint name, `active` or `none` |
| `label` | Label name |
| `priority` | `0` none, `1` urgent, `2` high, `3` medium, `4` low |
| `archived` | `true` or `false`; without it both are returned |
| `q` | Text in the title or description, or a task key |
| `limit`, `offset` | Page size (100, at most 500) and how many tasks to skip |

Repeat a filter to match any of its values (`status=Todo&status=Done`). Different filters narrow the list down together. Newest tasks come first. An unknown filter or name is an error.

### Read one

```bash
curl -H "Authorization: Bearer $TACKLE_TOKEN" "$TACKLE_URL/api/tasks/WEB-42"
```

Returns the task with its `comments` and `attachments`. `GET /api/tasks/WEB-42/timeline` returns comments and the history of changes.

### Create

```bash
curl -X POST -H "Authorization: Bearer $TACKLE_TOKEN" -H "Content-Type: application/json" \
  "$TACKLE_URL/api/tasks" \
  -d '{"project": "WEB", "title": "Nightly build failed", "status": "Todo", "assignee": "me", "labels": ["Bug"], "priority": 2}'
```

`project` and `title` are required. Without a `status` the task goes to the first status that counts as not started.

| Field | Value |
| --- | --- |
| `title`, `description` | Text; the description is Markdown |
| `status` | Status name |
| `assignee`, `reviewer` | Handle, `me`, or `null` for nobody |
| `sprint` | Name of a sprint in the task's project, `active`, or `null` for the backlog |
| `labels` | List of label names. When changing a task, `addLabels` and `removeLabels` leave the others alone |
| `priority` | `0`–`4`, as in the filter |
| `estimate` | Story points, or `null` |
| `dueDate` | `YYYY-MM-DD`, or `null` |

### Change, comment, delete

```bash
# Change: send only the fields that change
curl -X PATCH -H "Authorization: Bearer $TACKLE_TOKEN" -H "Content-Type: application/json" \
  "$TACKLE_URL/api/tasks/WEB-42" -d '{"status": "In Review", "reviewer": "maria"}'

# Comment, @mentions notify people as usual
curl -X POST -H "Authorization: Bearer $TACKLE_TOKEN" -H "Content-Type: application/json" \
  "$TACKLE_URL/api/tasks/WEB-42/comments" -d '{"body": "Deployed, @maria please check"}'

# Attach a file: the request body is the file itself
curl -X POST -H "Authorization: Bearer $TACKLE_TOKEN" -H "Content-Type: text/plain" \
  "$TACKLE_URL/api/tasks/WEB-42/attachments?name=build.log" --data-binary @build.log
```

| Request | Body |
| --- | --- |
| `POST /api/tasks/bulk` | `{"ids": ["WEB-1", "WEB-2"], "patch": {"status": "Done"}}`, anything but the title and description |
| `POST /api/tasks/delete`, `/restore`, `/archive` | `{"ids": ["WEB-1"]}`; only done and canceled tasks can be archived |
| `PATCH /api/comments/:id`, `DELETE /api/comments/:id` | `{"body": "…"}` to edit |
| `GET /api/attachments/:id`, `DELETE /api/attachments/:id` | The file itself |

## Names and ids

Names match regardless of case. Every object also has an `id` that survives renaming, so a script that has to keep working is better off with ids: send `statusId` instead of `status`, `projectId`, `assigneeId`, `reviewerId`, `sprintId`, `labelIds`, `addLabelIds` or `removeLabelIds`. Send one or the other, not both. If two statuses share a name, only the id will do.

`GET /api/workspace` lists people, projects, statuses, labels and sprints with their ids.

## Everything else

| Request | |
| --- | --- |
| `GET /api/me` | Who the token belongs to |
| `GET /api/history` | Comments and changes of every task |
| `GET /api/sync` | The whole workspace at once |
| `GET /api/events` | Changes as they happen ([Server-Sent Events](https://developer.mozilla.org/docs/Web/API/Server-sent_events)) |
| `POST /api/sprints` | `{"project": "WEB", "startDate": "2027-01-04", "endDate": "2027-01-17"}`, optionally `name` and `goal` |
| `PATCH /api/sprints/:id`, `DELETE /api/sprints/:id` | Same fields |
| `POST /api/sprints/:id/start` | |
| `POST /api/sprints/:id/complete` | `{"moveTo": "backlog"}`: where unfinished tasks go, `backlog`, `new` or a sprint id |
| `GET /api/notifications` | Your inbox |
| `GET /api/export` | JSON export, admins only |

The site itself uses this API, so it may change between versions of Tackle.

## Errors

Errors come with a matching HTTP status and a body like this:

```json
{ "error": "invalid", "message": "Unknown status \"In Revew\"" }
```

| Status | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid`, `ambiguous`, … | Something in the request is wrong; `message` says what |
| 401 | `invalid_token` | The token is wrong, expired or revoked |
| 403 | `read_only` | A read-only token tried to change something |
| 403 | `session_required` | Only possible in a signed-in browser |
| 403 | `forbidden` | Your role doesn't allow it |
| 404 | `not_found` | No such task, comment, file or endpoint |
