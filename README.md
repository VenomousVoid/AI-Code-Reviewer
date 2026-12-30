# AI Code Reviewer

Automated pull-request reviews for TypeScript and JavaScript repositories. Repository admins connect a GitHub App, enable repositories, and provide their own Gemini API key. Findings are validated before they are posted as GitHub review comments. Repository code is analyzed in memory; its scripts are never run.

## Architecture

```mermaid
flowchart TD
    ADMIN["Repository admin"] --> WEB["Vercel<br/>React app"]
    WEB -->|"/api requests"| API["Render<br/>Express API"]
    GH["GitHub"] -->|"Signed webhooks"| API
    API -->|"Create review jobs"| DB[("Neon<br/>PostgreSQL")]
    API -. "Wake in-process worker" .-> WORKER["Review worker<br/>in-process by default"]
    WORKER -->|"Claim jobs and save findings"| DB
    WORKER -->|"Fetch source and publish review"| GH
    WORKER -->|"Analyze with owner's key"| GEMINI["Google Gemini"]
```

For diagrams, data flows, and design details, see [the architecture guide](docs/ARCHITECTURE.md).

## Local Setup

**Requirements:** Node.js 24, PostgreSQL, and a configured GitHub App. Add the required values from `.env.example` to `.env`. Gemini keys are added by users in the app; they are encrypted at rest.

```bash
npm ci
cp .env.example .env
# Fill in the required environment values
npx prisma migrate dev
npm run dev
```

The development server runs on port `3000`. It can start without full configuration, but sign-in and reviews require the GitHub App, database, and encryption settings.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the API and Vite; run the in-process worker when configured |
| `npm run build` | Generate Prisma client and build the frontend |
| `npm run typecheck` | Type-check the project |
| `npm run lint` | Run ESLint |
| `npm test` | Run the Vitest suite |
