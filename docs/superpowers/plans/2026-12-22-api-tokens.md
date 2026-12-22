# API Tokens Implementation Plan

**Goal:** Let scripts work with Tackle over its API using personal tokens.

**Architecture:** `requireUser` accepts a bearer token besides the session cookie and enforces its access level. `server/refs.ts` turns human references into ids before the existing validation, so the mutation code stays untouched.

**Tech Stack:** Hono, node:sqlite, Preact, node:test, Playwright. No new dependencies.

**Spec:** [2026-12-22-api-tokens-design.md](../specs/2026-12-22-api-tokens-design.md)

## Global Constraints

- No AI attribution in commits, files or the pull request (CLAUDE.md).
- Every UI string in English and Russian.
- The site's own requests and responses don't change.

## Review Focus

- An event stream opened with a token that is later revoked or expires: it must end.
- A read-only token of an admin: must not reach invite links, which could create an admin account.
- Names in Cyrillic, in another case: must match.
- Two statuses or labels with one name: an error that says so.
- A mistyped filter: an error, not the full list.

## Task 1: Tokens on the server

**Files:** `server/db.ts` (migration 5 `api_tokens`, `toApiToken`), `shared/types.ts` (`ApiToken`, `TokenAccess`), `server/auth.ts` (`tokenAuth`, `requireSession`), new `server/api/tokens.ts`, `server/api/workspace.ts`, `server/api/auth.ts`, `server/app.ts` (event stream), `tests/api/tokens.test.ts`

- [x] Failing tests: create/list/revoke, hash only in the database, read-only refusal, expiry, blocked endpoints, deactivation, password reset, foreign bearer with a session, event stream ends
- [x] `GET/POST /tokens`, `DELETE /tokens/:id` for sessions only; `c.get('token')` is `{ id, access } | null`
- [x] Tests pass; commit

## Task 2: Reading and readable references

**Files:** new `server/refs.ts` (`taskId`, `taskIds`, `withIds`, `describeTasks`), new `server/api/read.ts` (`GET /me`, `/workspace`, `/tasks`, `/tasks/:id`), `server/api/tasks.ts`, `server/api/attachments.ts`, `server/api/sprints.ts`, `tests/api/tokens.test.ts`

- [x] Failing tests: every filter, paging, `WEB-42` in paths and `ids`, names in create/update/bulk, ambiguity, both forms at once, Cyrillic
- [x] Implement; tests pass; commit

## Task 3: Settings tab and documentation

**Files:** `src/pages/Settings.tsx`, `src/lib/i18n.ts`, `src/lib/locales/ru.ts`, `src/styles/app.css`, `docs/API.md`, `README.md`, `docs/DESIGN.md`, `docs/PLAN.md`, `tests/e2e/app.spec.ts`

- [x] Failing e2e test: create a token, use it, revoke it, it stops working
- [x] Implement; check both themes, both languages and a phone width; commit
