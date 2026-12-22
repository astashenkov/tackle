# API access with personal tokens

## Why

Everything Tackle can do already goes through `/api`, but only the web client can use it comfortably: a script has to sign in with a password and keep a cookie, there is no way to read one task or a filtered list, and every reference is an internal id. Scripts and integrations should be able to work with Tackle using a token.

## What it does

- **Tokens.** *Settings → API*: every member creates tokens for themselves: a name, access (read only or full) and a lifetime (30 days, 90 days, a year, or no expiry). The token is shown once; the database keeps only its hash. The list shows when each token was last used and lets its owner revoke it.
- **Rights.** A token acts as its owner, with the owner's role, and the owner's name appears in the task history. Tokens can't manage access: no creating or listing tokens, no password change, no invite or password reset links. Otherwise a leaked token could outlive its own revocation. Deactivating a member or resetting their password deletes their tokens.
- **Requests.** The existing API accepts `Authorization: Bearer tackle_…`. New: a filtered task list, one task with its comments and files, the workspace's people, projects, statuses, labels and sprints, and "who am I". Wherever a task is expected, `WEB-42` works; project, status, people, sprint and labels can be given by key, name or @handle.
- **Documentation.** `docs/API.md` with `curl` examples, linked from the settings tab.

## Not included

Outgoing webhooks, bot members (tokens that act as nobody in particular), per-project permissions, a versioned public API.

## Approaches

1. **Tokens for the existing API plus readable references** (chosen). One set of rules for the site and for scripts; the additions are small and every existing endpoint is available right away.
2. Tokens only. Quickest, but scripts would have to download the whole workspace and map ids by hand.
3. A separate `/api/v1`. A clean contract that can stay stable while the site changes, at the price of a second copy of every endpoint. Too much for this project's size.

## Decisions

- Reference fields sit next to the id fields instead of replacing them: `status: "In Review"` or `statusId: "…"`, never both. The site keeps sending ids.
- What you read you can write: tasks returned to a token carry `key`, `project`, `status`, `assignee`, `reviewer`, `creator`, `sprint` and `labels` in the same form the API accepts.
- Names match regardless of case, Cyrillic included. An ambiguous name is an error, not a guess.
- An unknown filter in the task list is an error: a typo must not return every task.
- A `Bearer` value without the `tackle_` prefix is ignored when there is a valid session, because sign-in proxies add their own.
