<!-- last-synced: 680da1d2b7bc65a29f483cabc14f14358dc7c9dc -->

# AI Code Reviewer Architecture

## Contents

- [Pitch](#pitch)
- [Architecture](#architecture)
- [Key Flows](#key-flows)
- [Decisions](#decisions)
- [Libraries](#libraries)
- [Database](#database)
- [Main APIs](#main-apis)
- [Security](#security)
- [Challenges](#challenges)
- [Future Scope](#future-scope)
- [Folder Map](#folder-map)

## Pitch

AI Code Reviewer connects a GitHub App to TypeScript and JavaScript repositories. Repository administrators can enable reviews and provide their own Gemini key. It extracts relevant pull-request context, asks Gemini for findings, validates those findings, and posts review comments.

The most distinctive part is the controlled pipeline: webhook to database job to in-process or standalone worker to context extraction to Gemini to validation to GitHub publishing.

## Architecture

```mermaid
flowchart TD
    ADMIN["Repository admin"]

    subgraph VERCEL["Vercel"]
        WEB["React 19 app<br/>static assets"]
        REWRITE["/api rewrite"]
    end

    subgraph RENDER["Render"]
        API["Express 5 API"]
        WORKER["Queue worker<br/>in-process (wake) or standalone (poll)"]
    end

    subgraph NEON["Neon"]
        DB[("PostgreSQL")]
    end

    subgraph GITHUB["GitHub"]
        APP["GitHub App<br/>authorization and webhooks"]
        PR["GitHub API<br/>installations, repositories,<br/>pull requests, reviews"]
    end

    GEMINI["Google Gemini"]

    ADMIN -->|"Uses browser"| WEB
    WEB -->|"Same-origin /api calls"| REWRITE
    REWRITE -->|"HTTPS rewrite"| API

    APP -->|"Signed webhooks"| API
    API -->|"Login, sync, and installation API calls"| PR
    API -->|"Read/write app data and queue jobs"| DB

    API -. "Wake when in-process mode is enabled" .-> WORKER
    WORKER -->|"Claim jobs, load key, save findings"| DB
    WORKER -->|"Check access and fetch diff and source"| PR
    WORKER -->|"Review context using owner's key"| GEMINI
    GEMINI -->|"Structured findings"| WORKER
    WORKER -->|"Check head and publish review"| PR
```

- **Vercel:** React 19 app and static assets.
- **Render:** Express API; the worker runs in-process when enabled or through the standalone worker entry point.
- **Neon:** PostgreSQL database and atomic review-job queue.
- **GitHub:** App authentication, installation data, source, pull-request metadata, and review comments.
- **Google Gemini:** Review analysis using the repository owner's stored API key.

## Key Flows

### Sign-in

```mermaid
sequenceDiagram
    actor Admin as Repository admin
    participant Web as Browser
    participant API as Express API
    participant GH as GitHub
    participant DB as PostgreSQL

    Admin->>Web: Sign in
    Web->>API: GET /api/auth/github/login
    API-->>Web: Set state cookie and redirect to GitHub
    Web->>GH: Authorize with GitHub App client ID and state
    GH-->>Web: Redirect with code and state
    Web->>API: GET callback with code, state, and cookie
    API->>API: Verify state
    API->>GH: Exchange code and fetch profile
    API->>GH: List installations and their repositories
    API->>DB: Sync access and store user and session hash/encrypted token
    API-->>Web: Set session cookie and redirect to dashboard
```

### Pull-request Review

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant API as Express API
    participant DB as PostgreSQL
    participant Worker as Worker
    participant LLM as Gemini

    GH->>API: Send pull-request webhook
    API->>API: Verify HMAC and validate payload
    API->>DB: Record delivery, dedupe, supersede old job, upsert current
    opt In-process worker enabled
        API->>Worker: Wake queue drain
    end
    API-->>GH: 202 Accepted
    Worker->>DB: Claim due job and set FETCHING
    Worker->>GH: Check owner access and fetch pull request files
    opt TypeScript or JavaScript changes
        Worker->>GH: Download source archive at head SHA
    end
    Worker->>Worker: Build bounded context package
    opt Analyzable source exists
        Worker->>LLM: Review context using owner's key
        LLM-->>Worker: Structured findings
        Worker->>Worker: Validate and deduplicate findings
    end
    Worker->>DB: Save findings, coverage, and metrics
    opt Auto-publish enabled with accepted findings
        Worker->>GH: Recheck head and publish review if not already posted
        Worker->>DB: Save publish status
    end
```

### Retry or Manual Publish

```mermaid
sequenceDiagram
    actor Admin as Repository admin
    participant Web as Browser
    participant API as Express API
    participant DB as PostgreSQL
    participant GH as GitHub
    participant Worker as Worker
    participant LLM as Gemini

    alt Retry failed or partial review
        Admin->>Web: Retry review
        Web->>API: POST /api/reviews/:id/retry
        API->>DB: Check user access and review state
        API->>GH: Check pull-request head
        alt Head has moved
            API->>DB: Mark review SUPERSEDED
        else Head is unchanged
            API->>DB: Reset review and queue job
            API->>Worker: Wake in-process worker if enabled
            Worker->>DB: Claim job
            alt Stored findings and previous publish failed
                Worker->>DB: Load saved findings
                Worker->>GH: Publish without Gemini
            else Analysis must run again
                Worker->>GH: Fetch source and diff
                Worker->>LLM: Analyze context with owner's key
                LLM-->>Worker: Structured findings
                Worker->>Worker: Validate findings
                Worker->>DB: Save findings and coverage
                Worker->>GH: Publish if enabled
            end
            Worker->>DB: Save final state
        end
    else Manually publish saved findings
        Admin->>Web: Publish findings
        Web->>API: POST /api/reviews/:id/publish
        API->>DB: Verify admin and reserve publish
        API->>GH: Check head/markers and create review
        API->>DB: Save published status
    end
```

## Decisions

| Decision | Why | Alternative not chosen | Trade-off |
|---|---|---|---|
| PostgreSQL-backed job queue | Jobs survive restarts and can be claimed atomically | Redis or pg-boss | Requires queue polling or wake handling |
| `FOR UPDATE SKIP LOCKED` | Prevents multiple workers from processing the same job | Application lock | Must keep the claim and status rules correct |
| In-process worker option | Works with free or low-cost hosting without another always-on service | Always-on standalone worker | Each worker process handles one job at a time |
| Deterministic context engine | Keeps source retrieval repeatable and independent of Gemini | Embedding or vector search | Less flexible for unrelated code |
| Stored Gemini key per user | The signed-in repository owner pays for and authorizes AI use | Platform-wide API key | More setup and consent for each owner |
| Zod and pure validation | External input and AI output both need strict schemas | Trust API or model responses | Extra code and repair attempts |
| GitHub review comments instead of commits | Produces review findings without changing repository code | Auto-fix commits | User must act on suggestions |

## Libraries

| Problem | Library | Why this one | Alternative |
|---|---|---|---|
| Database access | Prisma 7 | Typed models, migrations, and PostgreSQL support | Raw SQL |
| Queue storage | PostgreSQL + Prisma | Atomic state and no extra infrastructure | Redis |
| AI output | `@google/genai` | Direct Gemini structured generation | Another LLM provider |
| GitHub API | Octokit | GitHub App, REST, and webhook support | Direct HTTP calls |
| Source parsing | ts-morph | In-memory TypeScript and JavaScript analysis | Plain text search |
| Diff parsing | parse-diff | Structured changed-file and line information | Custom diff parser |
| Input validation | Zod | Shared runtime and DTO validation | Manual checks |

## Database

```mermaid
erDiagram
    WebhookDelivery {
        string id PK
        string deliveryId UK
        string event
    }
    User {
        string id PK
        BigInt githubId UK
        string login
    }
    Session {
        string id PK
        string tokenHash UK
        string userId FK
        string tokenCiphertext
        datetime expiresAt
    }
    ProviderKey {
        string id PK
        string userId FK, UK
        string ciphertext
        string last4
    }
    Installation {
        string id PK
        BigInt githubInstallationId UK
        string accountLogin
    }
    UserInstallation {
        string userId PK, FK
        string installationId PK, FK
    }
    Repository {
        string id PK
        BigInt githubRepoId UK
        string installationId FK
        boolean enabled
        boolean autoPublish
        string reviewOwnerId FK
    }
    UserRepository {
        string userId PK, FK
        string repositoryId PK, FK
        boolean isAdmin
    }
    ReviewJob {
        string id PK
        string repositoryId FK
        int prNumber
        string headSha
        ReviewJobStatus status
        PublishStatus publishStatus
    }
    Finding {
        string id PK
        string jobId FK
        string fingerprint
        string severity
        string title
        string path
        int startLine
    }
    User ||--o{ Session : "owns"
    User ||--o| ProviderKey : "stores"
    User ||--o{ UserInstallation : "belongs to"
    Installation ||--o{ UserInstallation : "granted to"
    Installation ||--o{ Repository : "contains"
    User ||--o{ UserRepository : "accesses"
    Repository ||--o{ UserRepository : "granted to"
    User o|--o{ Repository : "owns reviews"
    Repository ||--o{ ReviewJob : "has"
    ReviewJob ||--o{ Finding : "contains"
```

`WebhookDelivery` is intentionally unconnected: the schema has no foreign keys from delivery records to other models. Composite primary keys are `(userId, installationId)` on `UserInstallation` and `(userId, repositoryId)` on `UserRepository`; composite unique keys are `(repositoryId, prNumber, headSha)` on `ReviewJob` and `(jobId, fingerprint)` on `Finding`.

| Relation | Type | Why it exists | On delete |
|---|---|---|---|
| User to Session | One-to-many | Each browser session is independent | Cascade |
| User to ProviderKey | One-to-one | Stores one Gemini key per user | Cascade |
| User to Installation | Many-to-many | Users can install or access several GitHub App installations | Cascade join rows |
| Installation to Repository | One-to-many | One installation manages several repositories | Cascade |
| User to Repository | Many-to-many | Controls access and admin permission | Cascade join rows |
| User to Repository (review owner) | One-to-many, optional on repository | Identifies whose Gemini key is used for reviews | Set null |
| Repository to ReviewJob | One-to-many | One repository receives several pull-request reviews | Cascade |
| ReviewJob to Finding | One-to-many | A review stores all accepted findings | Cascade |

## Main APIs

| Route | Purpose | Auth |
|---|---|---|
| `POST /api/webhooks/github` | Receive GitHub delivery events and create review jobs | Webhook signature |
| `GET /api/auth/github/login` | Start GitHub App user authorization | Public |
| `GET /api/auth/github/callback` | Complete sign-in and resync access | State cookie |
| `POST /api/repositories/sync` | Resync installations and repositories | Session |
| `POST /api/reviews/:id/retry` | Retry or republish a failed review | Session and repository access |

## Security

| Risk | How it is handled |
|---|---|
| GitHub session theft | Random 32-byte session token in an HttpOnly, SameSite=Lax cookie (Secure in production); only its SHA-256 is stored |
| Gemini key exposure | AES-256-GCM encryption at rest; API returns only the key's final four characters |
| CSRF and unsafe mutations | Mutating `/api` requests require an Origin matching `APP_URL` |
| Webhook forgery | GitHub HMAC signature is verified before processing |
| Cross-user data access | Repository, review, finding, and settings queries require user access |
| Source and prompt logging | Pino redaction is configured and source, prompts, and model output are not logged |
| Third-party code execution | Source is downloaded and parsed in memory; repository scripts are never run |

## Challenges

| Problem | Cause | Fix |
|---|---|---|
| A worker can stop during a job | Its `lockedAt` timestamp remains after the process exits | Stale active jobs are marked failed after ten minutes so the failure is visible and retryable |
| Workers could repeatedly create publishes | Manual publishing or retries could run twice | Hidden review marker and stored publish state prevent double posts |
| Free-hosted workers could keep Neon awake | Interval polling continuously checked the queue | In-process mode drains on startup and wake; standalone mode may poll |

## Future Scope

| Next step | Already in place | Current setup | Why not yet |
|---|---|---|---|
| Run separate workers | Worker code and a PostgreSQL job queue | One worker inside the server process, on Render | Limited deployment resources |

## Folder Map

| Folder | Purpose |
|---|---|
| `src/` | React application |
| `src/pages/` | Dashboard, login, repositories, review detail, settings, docs, and preview screens |
| `src/components/` | Shared app shell and UI components |
| `src/landing/` | Public landing page and scoped styles |
| `server/` | Express API, worker, configuration, infrastructure, and domain modules |
| `server/modules/` | Auth, GitHub, repositories, settings, jobs, reviews, context, LLM, findings, and publishing |
| `shared/` | Zod schemas and types used by frontend and backend |
| `prisma/` | Database schema and migrations |
| `tests/` | Backend, worker, publishing, validation, and integration tests |
| `docs/` | Project specification and architecture documentation |
