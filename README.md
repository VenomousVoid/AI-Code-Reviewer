# AI Code Reviewer

GitHub-integrated automated pull request reviewer for TypeScript and JavaScript repositories. Repository administrators authenticate with GitHub, save their own Gemini API key (encrypted at rest with AES-256-GCM), and enable repositories to receive validated PR review comments.

## Architecture Overview

- **Frontend (`src/`, Vercel):** React 19 + React Router 8 + TanStack Query 5 + Tailwind CSS v4 (Geist dark theme). Calls same-origin `/api/*` endpoints.
- **Backend (`server/`, Render):** Express 5 API + PostgreSQL (`pg` + Prisma 7) + in-memory static context engine (`ts-morph` + `parse-diff` + `tar`) + `@google/genai` + Octokit GitHub App client.
- **Worker:** PostgreSQL-backed atomic job queue (`FOR UPDATE SKIP LOCKED`), running either in-process (`RUN_WORKER_IN_PROCESS=true`) or standalone (`tsx server/worker.ts`).

## Prerequisites

- Node.js 24 (`"engines": { "node": "24.x" }`)
- PostgreSQL database (such as Neon with pooled `DATABASE_URL` and direct `DIRECT_URL`)
- A GitHub App configured with:
  - **Callback URL:** `<APP_URL>/api/auth/github/callback`
  - **Setup URL (optional):** `<APP_URL>/api/github/setup`
  - **Webhook URL:** `<APP_URL>/api/webhooks/github`
  - **Permissions:** Pull requests (`Read & write`), Contents (`Read-only`), Metadata (`Read-only`)
  - **Subscribed events:** `Pull request`, `Installation`, `Installation repositories`

## Local Setup

1. Install dependencies (automatically runs `prisma generate`):
   ```bash
   npm ci
   ```

2. Create `.env` from `.env.example` and populate required variables:
   ```bash
   cp .env.example .env
   ```
   Generate a 32-byte base64 `ENCRYPTION_KEY`:
   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```
   Encode your GitHub App private key PEM file as base64 for `GITHUB_APP_PRIVATE_KEY_BASE64`:
   ```bash
   base64 -w 0 private-key.pem
   ```

3. Apply database migrations:
   ```bash
   npx prisma migrate dev
   ```

4. Start the development server (port 3000):
   ```bash
   npm run dev
   ```

## Scripts

- `npm run dev` — Run Express API, in-process worker, and Vite dev middleware on port 3000.
- `npm run build` — Generate Prisma client and build `dist/` for production frontend hosting.
- `npm start` — Start production API server (`NODE_ENV=production tsx server/index.ts`).
- `npm run typecheck` — Run `tsc --noEmit`.
- `npm run lint` — Run ESLint across the repository.
- `npm test` — Run Vitest suite.

## Production Deployment

1. **Backend (Render):**
   - Build command: `npm ci && npx prisma migrate deploy`
   - Start command: `npm start`
   - Configure all production environment variables (`NODE_ENV=production`, `APP_URL`, `DATABASE_URL`, `DIRECT_URL`, GitHub App secrets, `ENCRYPTION_KEY`, `GEMINI_MODEL`, `RUN_WORKER_IN_PROCESS`).
2. **Frontend (Vercel):**
   - Update `vercel.json` destination `https://REPLACE_ME.onrender.com/api/:path*` to point to your Render backend URL.
   - Build command: `npm run build`, output directory: `dist`.
