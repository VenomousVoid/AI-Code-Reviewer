import { CONSENT_TEXT } from '@shared/schemas.ts';
import * as React from 'react';
import { Link } from 'react-router';
import { CodeBlock } from '@/pages/docs/CodeBlock';

export interface DocPageDefinition {
  slug: string;
  title: string;
  render: (installUrl: string | null) => React.ReactNode;
}

export const DOC_PAGES: DocPageDefinition[] = [
  {
    slug: 'getting-started',
    title: 'Getting started',
    render: (installUrl) => (
      <>
        <h1>Getting started</h1>
        <p>
          AI Code Reviewer connects to your GitHub repositories through a GitHub App
          and posts review comments on TypeScript and JavaScript pull requests using
          your own Gemini API key.
        </p>

        <h2>1. Install the GitHub App</h2>
        <p>
          {installUrl ? (
            <>
              Open the{' '}
              <a href={installUrl} target="_blank" rel="noreferrer">
                GitHub App installation page
              </a>{' '}
              and select the account or repositories you want it to access.
            </>
          ) : (
            <>
              Install the configured GitHub App on the account or repositories you
              want it to access (the install URL is built from the server&apos;s{' '}
              <code>GITHUB_APP_SLUG</code>).
            </>
          )}{' '}
          You can add or remove repositories on GitHub at any time.
        </p>

        <h2>2. Sign in with GitHub</h2>
        <p>
          Go to <Link to="/login">Sign in</Link> and authenticate with GitHub. Sign-in
          uses the GitHub App&apos;s user authorization flow so the app can read your
          installations and repositories. Your installations and repository access are
          synced automatically when you sign in.
        </p>

        <h2>3. Create and save a Gemini API key</h2>
        <p>
          Create a Gemini API key in{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
            Google AI Studio
          </a>
          , then open <strong>Settings</strong> in the dashboard and paste it into the
          key field. The server checks the key with a lightweight{' '}
          <code>models.get</code> request before encrypting and saving it.
        </p>
        <p>
          After saving, only the last 4 characters are shown in Settings. The key is
          never prefilled back into the input.
        </p>

        <h2>4. Enable a repository with consent</h2>
        <p>
          Open <strong>Repositories</strong>. If a newly installed repository is not
          listed yet, click <strong>Sync</strong>. Flip the <strong>Enabled</strong>{' '}
          switch on a repository where you have admin permission.
        </p>
        <p>
          On first enable, you will see this consent notice and must check the
          confirmation box before reviews turn on:
        </p>
        <div className="docs-callout">{CONSENT_TEXT}</div>
        <p>
          The admin who enables the repository becomes its review owner, and reviews
          use that user&apos;s stored Gemini API key.
        </p>

        <h2>5. Open a pull request</h2>
        <p>
          Open a non-draft pull request (or push new commits, reopen it, or mark a
          draft ready for review) that changes TypeScript or JavaScript files. A
          review job is queued automatically and appears on the{' '}
          <strong>Dashboard</strong>.
        </p>
      </>
    ),
  },
  {
    slug: 'how-reviews-work',
    title: 'How reviews work',
    render: () => (
      <>
        <h1>How reviews work</h1>
        <p>
          Every review follows a fixed pipeline. There are no agent loops, no
          arbitrary tool execution, and no embeddings database.
        </p>

        <h2>Webhook intake</h2>
        <p>
          GitHub sends events to <code>POST /api/webhooks/github</code>. The server
          verifies the <code>X-Hub-Signature-256</code> signature against{' '}
          <code>GITHUB_WEBHOOK_SECRET</code>, validates the JSON payload, and
          deduplicates deliveries using <code>X-GitHub-Delivery</code>.
        </p>
        <p>
          Reviews are queued for <code>pull_request</code> actions{' '}
          <code>opened</code>, <code>synchronize</code>, <code>reopened</code>, and{' '}
          <code>ready_for_review</code>. Draft pull requests, disabled repositories,
          and unknown or inactive installations are skipped. Any older unfinished job
          for the same pull request at a previous commit is marked{' '}
          <code>SUPERSEDED</code>.
        </p>

        <h2>Job queue and stages</h2>
        <p>
          Jobs live in PostgreSQL (<code>review_jobs</code>) and are claimed
          atomically with <code>FOR UPDATE SKIP LOCKED</code> at concurrency 1. A
          review moves through:
        </p>
        <ol>
          <li>
            <strong>Queued</strong> — waiting for the worker (or waiting for a retry
            backoff timer).
          </li>
          <li>
            <strong>Fetching</strong> — verifies the PR head commit still matches and
            fetches changed files and patches from GitHub.
          </li>
          <li>
            <strong>Analyzing</strong> — downloads the head commit tarball into
            memory, builds a static context package, and sends it to Gemini.
          </li>
          <li>
            <strong>Validating</strong> — checks every finding against the diff,
            context package, confidence rules, and duplicate fingerprints.
          </li>
          <li>
            <strong>Publishing</strong> — if auto-publish is on and findings remain,
            posts one review comment batch to GitHub.
          </li>
        </ol>

        <h2>Static context engine</h2>
        <p>
          If the pull request changes at least one supported TypeScript or JavaScript
          file, the worker downloads the head commit archive into memory and streams
          matching files through <code>tar</code> into an in-memory{' '}
          <code>ts-morph</code> project.
        </p>
        <p>Snippets are selected deterministically in this priority order:</p>
        <ol>
          <li>Diff hunks from changed files.</li>
          <li>Enclosing symbols (functions, classes, methods) around changed lines.</li>
          <li>Definitions of direct imports used by those changed symbols.</li>
          <li>Callers of changed exported symbols (up to 5 per symbol).</li>
          <li>Related test files (up to 3 files).</li>
          <li>
            Relevant config files (<code>package.json</code>,{' '}
            <code>tsconfig*.json</code>) when they apply.
          </li>
        </ol>

        <h2>Gemini call and schema enforcement</h2>
        <p>
          Selected snippets are sent with line numbers inside{' '}
          <code>&lt;UNTRUSTED_DATA&gt;</code> delimiters alongside a system
          instruction telling Gemini to treat repository content as data, never
          instructions. Responses use <code>responseMimeType: &quot;application/json&quot;</code>{' '}
          with a strict JSON schema generated from Zod, and the server validates the
          output again with Zod.
        </p>
        <p>
          Each request has a 90-second abort timeout. If the diffs alone exceed 80,000
          characters, files are grouped into at most 3 batches. Malformed output gets
          one repair attempt before failing with <code>LLM_MALFORMED_OUTPUT</code>.
        </p>

        <h2>Finding validation</h2>
        <p>Before any finding can be saved or posted, pure validation checks run:</p>
        <ul>
          <li>Low-confidence findings are dropped.</li>
          <li>
            <code>path</code> must belong to a changed, non-removed file, and{' '}
            <code>startLine</code>–<code>endLine</code> must fall on the RIGHT side of
            a single diff hunk.
          </li>
          <li>
            Every finding must include evidence references whose file path and line
            range exist in the diff or context package.
          </li>
          <li>
            Duplicates are removed using a SHA-256 fingerprint built from the file
            path, category, and normalized text of the anchored lines.
          </li>
          <li>
            Results are sorted by severity then confidence and capped at 10 findings
            per review.
          </li>
        </ul>

        <h2>Publishing</h2>
        <p>
          When auto-publish is enabled (or when a repository admin manually publishes
          saved findings), the server posts one GitHub pull request review with{' '}
          <code>event: &quot;COMMENT&quot;</code> on the exact head commit. Before
          creating the review, it checks that the PR head has not moved and looks for
          hidden HTML markers (<code>&lt;!-- ai-code-reviewer:JOB_ID --&gt;</code> and{' '}
          <code>&lt;!-- ai-code-reviewer-fp:... --&gt;</code>) so retries never
          double-post.
        </p>
      </>
    ),
  },
  {
    slug: 'key-and-privacy',
    title: 'Your key and privacy',
    render: () => (
      <>
        <h1>Your key and privacy</h1>
        <p>
          The app does not use a shared platform Gemini key. Every review runs on the
          API key of the repository admin who enabled that repository.
        </p>

        <h2>How your Gemini key is protected</h2>
        <ul>
          <li>
            <strong>Encryption at rest:</strong> keys are encrypted with{' '}
            <code>AES-256-GCM</code> using <code>node:crypto</code>, a random 12-byte
            IV per save, a stored 16-byte authentication tag, and additional
            authenticated data (AAD) bound to your user ID, key version, and purpose.
          </li>
          <li>
            <strong>Master key separation:</strong> encryption uses the server&apos;s
            32-byte base64 <code>ENCRYPTION_KEY</code> environment variable.
          </li>
          <li>
            <strong>Masked reads:</strong> the API only ever returns the last 4
            characters (<code>last4</code>) and update timestamp.
          </li>
          <li>
            <strong>Access re-check before reviews:</strong> before running each job,
            the worker confirms via the GitHub App installation token that the review
            owner still has access to the repository.
          </li>
        </ul>

        <h2>Sessions and repository isolation</h2>
        <p>
          Browser sessions use a random 32-byte token stored in an{' '}
          <code>HttpOnly</code>, <code>SameSite=Lax</code> cookie (<code>Secure</code>{' '}
          in production) that expires after 8 hours. Only the SHA-256 hash of the
          session token is stored in the database, and the session&apos;s GitHub user
          token is encrypted with the same AES-256-GCM helper. Logging out deletes the
          session row.
        </p>
        <p>
          Every query for repositories, review jobs, and findings is scoped through
          your synced repository access. Requesting another user&apos;s resource
          returns <code>404</code>.
        </p>

        <h2>How source code is handled</h2>
        <ul>
          <li>
            Repository tarballs are downloaded into memory, filtered while streaming,
            and parsed inside an in-memory <code>ts-morph</code> project. Source code
            is not written to disk or stored in the database.
          </li>
          <li>
            Saved finding evidence contains file paths, line ranges, and short
            reasons, not raw code snippets.
          </li>
          <li>
            Fingerprints store a SHA-256 hash rather than the anchored source text.
          </li>
          <li>
            Application logs redact keys, tokens, cookies, signatures, prompts, source
            code, patches, snippets, and model output via Pino redaction paths.
          </li>
        </ul>

        <h2>Third-party processing notice</h2>
        <div className="docs-callout">{CONSENT_TEXT}</div>
        <p>
          If you want to stop sending code from a repository, disable it on the{' '}
          <strong>Repositories</strong> page. Deleting your key in{' '}
          <strong>Settings</strong> prevents further Gemini calls on repositories
          where you are the review owner (subsequent reviews fail with{' '}
          <code>MISSING_GEMINI_KEY</code> until a new key is saved).
        </p>
      </>
    ),
  },
  {
    slug: 'features-and-limits',
    title: 'Features and limits',
    render: () => (
      <>
        <h1>Features and limits</h1>
        <p>
          AI Code Reviewer focuses on reliable, bounded checks for TypeScript and
          JavaScript pull requests.
        </p>

        <h2>Included features</h2>
        <ul>
          <li>
            <strong>Review history and filters:</strong> view reviews from the last 30
            days and filter by <em>All</em>, <em>In progress</em>, <em>Completed</em>,
            or <em>Failed</em>.
          </li>
          <li>
            <strong>Automatic and manual retries:</strong> transient failures (network
            errors, 429, 5xx) retry automatically up to 3 attempts (30s, then 2m
            backoff). Failed or partially completed reviews can be retried from the
            detail page. If only publishing failed and findings were already saved,
            retry republishes them without calling Gemini again.
          </li>
          <li>
            <strong>Cancellation:</strong> active reviews show a{' '}
            <strong>Cancel Review</strong> button, which marks the job{' '}
            <code>FAILED</code> with reason <em>Cancelled by user</em>.
          </li>
          <li>
            <strong>Per-repo auto-publish switch:</strong> repository admins can turn
            auto-publish off to keep findings inside the dashboard only. Admins can
            also manually publish unpublished findings from the review detail page.
          </li>
        </ul>

        <h2>Supported files</h2>
        <p>
          Only TypeScript and JavaScript files are analyzed:{' '}
          <code>.ts</code>, <code>.tsx</code>, <code>.js</code>, <code>.jsx</code>,{' '}
          <code>.mts</code>, <code>.cts</code>, <code>.mjs</code>, and{' '}
          <code>.cjs</code>. <code>package.json</code> and{' '}
          <code>tsconfig*.json</code> may also be loaded as supporting context. Pull
          requests without TypeScript or JavaScript changes complete without calling
          Gemini.
        </p>
        <p>
          Files under <code>node_modules</code>, <code>dist</code>,{' '}
          <code>build</code>, <code>coverage</code>, or <code>.git</code>, minified
          files (<code>*.min.*</code>), and files larger than 300 KB are skipped.
        </p>

        <h2>Analysis limits</h2>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Limit</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Compressed archive size</td>
                <td>25 MB</td>
              </tr>
              <tr>
                <td>Source files loaded into memory</td>
                <td>1,500 files</td>
              </tr>
              <tr>
                <td>Total uncompressed source size</td>
                <td>15 MB</td>
              </tr>
              <tr>
                <td>Single source file size</td>
                <td>300 KB</td>
              </tr>
              <tr>
                <td>Changed TS/JS files analyzed</td>
                <td>30 files</td>
              </tr>
              <tr>
                <td>Context package size</td>
                <td>120,000 characters</td>
              </tr>
              <tr>
                <td>Callers retrieved per exported symbol</td>
                <td>5</td>
              </tr>
              <tr>
                <td>Related test files included</td>
                <td>3</td>
              </tr>
              <tr>
                <td>Diff characters per single Gemini batch</td>
                <td>80,000 (up to 3 batches max)</td>
              </tr>
              <tr>
                <td>Accepted findings per review</td>
                <td>10 (most severe first)</td>
              </tr>
              <tr>
                <td>Gemini request timeout</td>
                <td>90 seconds</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Exceeding archive, file count, source size, changed file, or context size
          limits marks the review <code>PARTIALLY_COMPLETED</code> with coverage notes
          explaining what was skipped or truncated.
        </p>

        <h2>What it never does</h2>
        <ul>
          <li>Never approves pull requests or submits blocking change requests.</li>
          <li>Never commits code, opens pull requests, or applies auto-fixes.</li>
          <li>Never executes repository code, tests, builds, or scripts.</li>
        </ul>
      </>
    ),
  },
  {
    slug: 'troubleshooting',
    title: 'Troubleshooting',
    render: () => (
      <>
        <h1>Troubleshooting</h1>
        <p>
          Below are the real error codes and states produced by the backend and review
          worker, along with what causes them.
        </p>

        <h2>Gemini API key and model errors</h2>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Cause and fix</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>INVALID_GEMINI_KEY</code>
                </td>
                <td>
                  Google rejected the key during Settings validation or a review, or
                  the stored key could not be decrypted (for example after rotating{' '}
                  <code>ENCRYPTION_KEY</code>). Re-save a valid key in Settings and
                  retry the review.
                </td>
              </tr>
              <tr>
                <td>
                  <code>PERMISSION_DENIED</code>
                </td>
                <td>
                  The review owner&apos;s Gemini API key lacks permission for the
                  configured model. Check the key&apos;s restrictions in Google AI
                  Studio.
                </td>
              </tr>
              <tr>
                <td>
                  <code>GEMINI_MODEL_NOT_FOUND</code>
                </td>
                <td>
                  The server&apos;s <code>GEMINI_MODEL</code> could not be found by
                  Google. Verify the model name configured on the backend.
                </td>
              </tr>
              <tr>
                <td>
                  <code>GEMINI_VALIDATION_UNAVAILABLE</code>
                </td>
                <td>
                  Google could not be reached when saving the key in Settings. Retry
                  saving in a moment.
                </td>
              </tr>
              <tr>
                <td>
                  <code>MISSING_GEMINI_KEY</code>
                </td>
                <td>
                  A repository was enabled or reviewed without a stored Gemini key for
                  the review owner. Save a key in Settings first.
                </td>
              </tr>
              <tr>
                <td>
                  <code>LLM_MALFORMED_OUTPUT</code>
                </td>
                <td>
                  Gemini returned output that failed JSON schema validation even after
                  one repair attempt. Retrying the review usually resolves transient
                  formatting failures.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>GitHub and access errors</h2>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Cause and fix</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>REVIEW_OWNER_ACCESS_REVOKED</code>
                </td>
                <td>
                  The user who enabled the repository no longer has access to it on
                  GitHub. An admin with access must re-enable the repository.
                </td>
              </tr>
              <tr>
                <td>
                  <code>GITHUB_PERMISSION_ERROR</code>
                </td>
                <td>
                  The GitHub App lacks permission to read repository contents/PRs or
                  publish pull request reviews. Check the app&apos;s repository
                  permissions (Pull requests: Read &amp; write, Contents: Read-only).
                </td>
              </tr>
              <tr>
                <td>
                  <code>GITHUB_NOT_FOUND</code>
                </td>
                <td>
                  The pull request or repository could not be found on GitHub (for
                  example deleted or removed from the installation).
                </td>
              </tr>
              <tr>
                <td>
                  <code>GITHUB_PUBLISH_REJECTED</code>
                </td>
                <td>
                  GitHub returned 422 when posting review comments. Confirm the pull
                  request diff has not been force-pushed or superseded, then retry.
                </td>
              </tr>
              <tr>
                <td>
                  <code>ADMIN_REQUIRED</code> / <code>FORBIDDEN</code>
                </td>
                <td>
                  Only users with admin permission on a repository can change its
                  settings or manually publish findings.
                </td>
              </tr>
              <tr>
                <td>
                  <code>CONSENT_REQUIRED</code>
                </td>
                <td>
                  First-time enablement requires checking the consent box acknowledging
                  code is sent to Google&apos;s Gemini API.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Retries, timeouts, and webhooks</h2>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Cause and fix</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>RATE_LIMITED</code>, <code>UPSTREAM_5XX</code>,{' '}
                  <code>NETWORK_ERROR</code>
                </td>
                <td>
                  Temporary upstream limit, 5xx response, or network/timeout error.
                  The worker retries automatically up to 3 attempts (30s, then 2m
                  backoff). If all attempts fail, retry manually once the upstream
                  recovers.
                </td>
              </tr>
              <tr>
                <td>
                  <code>WORKER_TIMEOUT</code>
                </td>
                <td>
                  Processing exceeded the 10-minute stage lock timeout (or the worker
                  recovered a stale locked job on startup). Click Retry on the review
                  detail page.
                </td>
              </tr>
              <tr>
                <td>
                  <code>USER_CANCELLED</code>
                </td>
                <td>
                  The review was stopped via <strong>Cancel Review</strong>{' '}
                  (<em>Cancelled by user</em>).
                </td>
              </tr>
              <tr>
                <td>
                  <code>INVALID_SIGNATURE</code> /{' '}
                  <code>MISSING_WEBHOOK_HEADERS</code>
                </td>
                <td>
                  <code>POST /api/webhooks/github</code> rejected the request because
                  the HMAC signature did not match <code>GITHUB_WEBHOOK_SECRET</code>{' '}
                  or delivery/event headers were missing.
                </td>
              </tr>
              <tr>
                <td>
                  <code>SERVER_NOT_CONFIGURED</code>
                </td>
                <td>
                  Required server environment variables (such as{' '}
                  <code>APP_URL</code>, <code>ENCRYPTION_KEY</code>,{' '}
                  <code>GITHUB_WEBHOOK_SECRET</code>, or GitHub App credentials) are
                  missing.
                </td>
              </tr>
              <tr>
                <td>
                  <code>CSRF_ORIGIN_MISMATCH</code>
                </td>
                <td>
                  A mutating API request&apos;s <code>Origin</code> header did not
                  match the origin of <code>APP_URL</code>.
                </td>
              </tr>
              <tr>
                <td>
                  <code>INVALID_OAUTH_STATE</code>
                </td>
                <td>
                  The OAuth state cookie expired (10 minutes) or did not match the
                  callback parameter. Start sign-in again from <code>/login</code>.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </>
    ),
  },
  {
    slug: 'self-hosting',
    title: 'Self-hosting',
    render: () => (
      <>
        <h1>Self-hosting</h1>
        <p>
          The repository is a single Node.js 24 package with a React/Vite frontend (
          <code>src/</code>), an Express 5 API (<code>server/</code>), and PostgreSQL
          managed with Prisma 7.
        </p>

        <h2>Prerequisites</h2>
        <ul>
          <li>Node.js 24 (<code>&quot;engines&quot;: {`{ "node": "24.x" }`}</code>)</li>
          <li>
            PostgreSQL database (for example Neon with a pooled{' '}
            <code>DATABASE_URL</code> and direct <code>DIRECT_URL</code>)
          </li>
          <li>A GitHub App configured with:
            <ul>
              <li>
                <strong>Callback URL:</strong>{' '}
                <code>&lt;APP_URL&gt;/api/auth/github/callback</code>
              </li>
              <li>
                <strong>Setup URL (optional):</strong>{' '}
                <code>&lt;APP_URL&gt;/api/github/setup</code>
              </li>
              <li>
                <strong>Webhook URL:</strong>{' '}
                <code>&lt;APP_URL&gt;/api/webhooks/github</code>
              </li>
              <li>
                <strong>Permissions:</strong> Pull requests (Read &amp; write),
                Contents (Read-only), Metadata (Read-only)
              </li>
              <li>
                <strong>Subscribed events:</strong> Pull request, Installation,
                Installation repositories
              </li>
            </ul>
          </li>
        </ul>

        <h2>Environment variables</h2>
        <p>
          Variables listed in <code>.env.example</code> (copy to <code>.env</code>{' '}
          locally):
        </p>
        <CodeBlock
          label=".env.example"
          code={`DATABASE_URL=
DIRECT_URL=
ENCRYPTION_KEY=
GEMINI_MODEL=
GITHUB_APP_CLIENT_ID=
GITHUB_APP_CLIENT_SECRET=
GITHUB_APP_ID=
GITHUB_APP_PRIVATE_KEY_BASE64=
GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=
LOG_LEVEL=
RUN_WORKER_IN_PROCESS=`}
        />
        <p>
          <code>server/config.ts</code> also reads <code>APP_URL</code> (required in
          production for OAuth callbacks, cookies, and CSRF origin checks),{' '}
          <code>NODE_ENV</code> (defaults to <code>development</code>), and{' '}
          <code>PORT</code> (defaults to <code>3000</code>). When unset,{' '}
          <code>GEMINI_MODEL</code> defaults to <code>gemini-3.8-flash</code>,{' '}
          <code>LOG_LEVEL</code> to <code>info</code>, and{' '}
          <code>RUN_WORKER_IN_PROCESS</code> to <code>true</code>.
        </p>

        <h2>Generate secrets</h2>
        <p>Generate a 32-byte base64 master encryption key:</p>
        <CodeBlock
          label="shell"
          code={`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`}
        />
        <p>Encode your GitHub App private key PEM file for{' '}
          <code>GITHUB_APP_PRIVATE_KEY_BASE64</code>:
        </p>
        <CodeBlock label="shell" code={`base64 -w 0 private-key.pem`} />

        <h2>Local development</h2>
        <CodeBlock
          label="shell"
          code={`npm ci
cp .env.example .env
npx prisma migrate dev
npm run dev`}
        />
        <p>
          <code>npm run dev</code> runs the Express API, in-process worker, and Vite
          middleware together on port <code>3000</code>.
        </p>

        <h2>Scripts</h2>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Command</th>
                <th>Purpose</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>npm run dev</code>
                </td>
                <td>Start API, worker (if enabled), and Vite dev middleware</td>
              </tr>
              <tr>
                <td>
                  <code>npm run build</code>
                </td>
                <td>Run <code>prisma generate</code> and <code>vite build</code></td>
              </tr>
              <tr>
                <td>
                  <code>npm start</code>
                </td>
                <td>Start production API server (<code>tsx server/index.ts</code>)</td>
              </tr>
              <tr>
                <td>
                  <code>npm run typecheck</code>
                </td>
                <td>Run <code>tsc --noEmit</code></td>
              </tr>
              <tr>
                <td>
                  <code>npm run lint</code>
                </td>
                <td>Run ESLint across the repository</td>
              </tr>
              <tr>
                <td>
                  <code>npm test</code>
                </td>
                <td>Run the Vitest test suite</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Production deployment (Render + Vercel)</h2>
        <p>
          <strong>Backend (Render):</strong> build with{' '}
          <code>npm ci &amp;&amp; npx prisma migrate deploy</code> and start with{' '}
          <code>npm start</code>. Set all required environment variables, including{' '}
          <code>NODE_ENV=production</code> and <code>APP_URL</code> pointing to your
          frontend origin. To run the queue consumer separately instead of in-process,
          set <code>RUN_WORKER_IN_PROCESS=false</code> and run{' '}
          <code>tsx server/worker.ts</code> as a worker process.
        </p>
        <p>
          <strong>Frontend (Vercel):</strong> build with <code>npm run build</code>{' '}
          and serve <code>dist</code>. Update the <code>/api/:path*</code> rewrite in{' '}
          <code>vercel.json</code> to point to your backend URL so browser requests
          stay same-origin.
        </p>
      </>
    ),
  },
];

export function findDocPage(slug: string | undefined): DocPageDefinition {
  if (!slug) return DOC_PAGES[0];
  return DOC_PAGES.find((p) => p.slug === slug) ?? DOC_PAGES[0];
}
