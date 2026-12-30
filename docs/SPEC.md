# AI Code Reviewer Specification

## 1. Product

AI Code Reviewer is a GitHub-integrated review tool for TypeScript and JavaScript pull requests.

Users sign in with a GitHub App, install the app, store their own Gemini API key, enable repositories, and receive validated findings. The review pipeline is deterministic and controlled:

```text
Webhook -> Review job -> Worker -> Diff and source -> Context engine -> Gemini -> Validation -> Publish
```

## 2. Deployment

| Part | Deployment |
|---|---|
| React frontend | Vercel |
| Express API | Render |
| PostgreSQL | Neon |
| Standalone worker | Optional separate process; the default can run inside the API process |
| AI provider | Google Gemini |

Development runs the Express API and Vite middleware on `0.0.0.0:3000`.

## 3. Technology

- Node.js 24
- React 19, React Router 8, TanStack Query 5
- Express 5, Zod 4
- Prisma 7.10.1 and PostgreSQL
- Octokit and GitHub Webhooks
- Google Gen AI SDK
- ts-morph, parse-diff, and tar
- Tailwind CSS 4
- Vitest and Supertest

Prisma migrations live in `prisma/migrations`. Never use `prisma db push`.

## 4. Core Requirements

### Authentication

- Use the GitHub App user authorization flow.
- Verify short-lived state cookies.
- Store only a SHA-256 hash of each 32-byte session token.
- Use an HttpOnly, `SameSite=Lax` cookie.
- Encrypt GitHub user tokens and Gemini keys at rest.
- Scope repositories, jobs, and findings through the user's repository access.
- Only repository administrators may change repository settings.

### API Keys

- AES-256-GCM is used for Gemini keys.
- Validate keys with a cheap Gemini models request before saving.
- Return only the final four characters.
- Never log keys, tokens, source, prompts, or model output.

### CSRF and Security

- Mutating requests must include an `Origin` equal to `APP_URL`.
- Production uses Helmet and a trusted proxy setting.
- Apply rate limits to authentication, key, and retry endpoints.
- Production refuses to start with missing required configuration.
- Development can start in an unconfigured state and reports `configured: false`.

## 5. Review Pipeline

### Webhook

`POST /api/webhooks/github`:

1. Read the raw JSON body before general JSON parsing.
2. Verify `X-Hub-Signature-256`.
3. Validate delivery ID and event fields.
4. Deduplicate delivery events.
5. Skip drafts, disabled repositories, and unknown installations.
6. Record the delivery and create or supersede review jobs.
7. Respond with `202` immediately and wake the worker.

Supported pull-request actions:

- `opened`
- `synchronize`
- `reopened`
- `ready_for_review`

Installation actions and repository removals, suspensions, and deletions must update installation state.

### Worker

- Claim queued jobs atomically with `FOR UPDATE SKIP LOCKED`.
- Requeue jobs locked for more than ten minutes.
- Use one worker concurrency slot.
- Drain the queue on startup and on explicit wake calls in in-process mode.
- Do not continuously poll when the in-process worker is enabled.
- Retry network errors, HTTP 5xx errors, and HTTP 429 errors.
- Maximum attempts: 3.
- Backoff: 30 seconds, then 2 minutes.
- Fail invalid keys, permission errors, and validation errors immediately.

### Context Engine

The context engine fetches pull-request files and patches, downloads the source archive in memory, filters supported source files, and builds a deterministic `ContextPackage`.

Retrieval priority:

1. Diff hunks
2. Enclosing symbols
3. Direct import definitions
4. Callers of changed exported symbols
5. Related tests
6. Relevant configuration

Limits:

| Resource | Limit |
|---|---|
| Compressed archive | 25 MB |
| Source files | 1,500 |
| Source size | 15 MB |
| Changed TypeScript or JavaScript files | 30 |
| Context characters | 120,000 |

Exceeded limits are reported as partial coverage. Source is never written to disk or the database.

### Gemini

- Use the user's stored key.
- Use structured JSON output.
- Validate the result with Zod again.
- Abort requests after 90 seconds.
- Split large diffs into at most three related-file batches.
- Treat repository content, pull-request text, and comments as untrusted data.
- Report only evidence-backed defects.
- Do not report formatting or style preferences.

### Findings

Accepted findings:

- Severity: critical, high, medium, or low
- Confidence: high, medium, or low
- Low-confidence findings are removed
- Path must be a changed file
- Lines must exist on the right side of the same diff hunk
- Evidence must exist in the context package or diff
- Findings are deduplicated and limited to ten

Store metrics and coverage separately from finding code evidence. Evidence consists of references and reasons, not source snippets.

### Publishing

- Publish one GitHub review per job when auto-publish is enabled.
- Use event `COMMENT`.
- Never approve or request changes.
- Skip publishing if the pull-request head moved.
- Add `<!-- ai-code-reviewer:JOB_ID -->` to the review body.
- Check for an existing marker before retrying.
- Do not repost an existing fingerprint.

## 6. Data Model

| Model | Main purpose |
|---|---|
| `User` | GitHub identity |
| `Session` | 8-hour browser session |
| `ProviderKey` | Encrypted Gemini key |
| `Installation` | GitHub App installation |
| `UserInstallation` | User-to-installation access |
| `Repository` | Managed repository settings and consent |
| `UserRepository` | User access and administrator permission |
| `WebhookDelivery` | Delivery deduplication |
| `ReviewJob` | Review pipeline state and queue |
| `Finding` | Validated finding output |

Review jobs use status values for queueing, fetching, analysis, validation, publishing, completion, partial completion, failure, and supersession.

## 7. Main APIs

| Route | Purpose |
|---|---|
| `GET /api/health` | Public readiness and configuration status |
| `GET /api/auth/github/login` | Start sign-in |
| `GET /api/auth/github/callback` | Finish sign-in |
| `POST /api/auth/logout` | End a session |
| `GET /api/me` | Return the signed-in user |
| `GET /api/dashboard` | Return dashboard counts and reviews |
| `GET /api/repositories` | List accessible repositories |
| `POST /api/repositories/sync` | Resync GitHub installations |
| `PATCH /api/repositories/:id` | Change repository settings |
| `GET /api/reviews` | List and filter reviews |
| `GET /api/reviews/:id` | Read review detail |
| `POST /api/reviews/:id/retry` | Retry or republish a review |
| `PUT /api/settings/gemini-key` | Save or replace a Gemini key |
| `DELETE /api/settings/gemini-key` | Remove a Gemini key |
| `POST /api/webhooks/github` | Receive GitHub webhooks |

## 8. Frontend

Public routes:

- `/` — landing page
- `/docs` — documentation
- `/docs/:page` — documentation page
- `/login` — sign-in

Authenticated routes:

- `/dashboard`
- `/repositories`
- `/settings`
- `/reviews/:id`

Development also exposes `/__preview`; production does not include this route.

### Design

- Dark, minimal Swiss-style dashboard
- Medium-high density
- 8px control radius and 12px card radius
- Geist Sans for UI and Geist Mono for code, paths, and SHAs
- Orange reserved for primary actions, active navigation, links, focus, and running status
- Loading skeletons, empty states, error states, and partial states
- Poll active visible reviews every 5 seconds
- Accessible labels, visible focus, text and icon status indicators

## 9. Engineering Rules

- Keep routes thin and call domain services.
- Let each repository module own Prisma access.
- Keep context-engine code independent from LLM code.
- Expose an `LlmProvider` interface with Gemini and mock implementations.
- Validate external input.
- Add focused tests for behavior changes.
- Use consistent JSON error responses.
- Do not return stack traces or secrets.
- Do not execute repository code or tests.
