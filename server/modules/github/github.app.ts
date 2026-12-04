import { App, RequestError } from 'octokit';
import { getConfig } from '../../config.ts';

export interface PullRequestMetadata {
  headSha: string;
  baseSha: string;
  title: string;
  htmlUrl: string;
  draft: boolean;
  state: string;
}

export interface PullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface TarballDownloadResult {
  data: Uint8Array;
  exceededLimit: boolean;
}

export interface PullRequestReviewRecord {
  id: number;
  body: string;
}

export interface PullRequestReviewCommentRecord {
  id: number;
  body: string;
  path: string;
}

export interface PullRequestReviewCommentDraft {
  path: string;
  line: number;
  side: 'RIGHT';
  start_line?: number;
  start_side?: 'RIGHT';
  body: string;
}

export interface CreatePullRequestReviewInput {
  commitId: string;
  body: string;
  comments: PullRequestReviewCommentDraft[];
}

export interface GitHubAppClient {
  getPullRequest(
    installationId: bigint,
    fullName: string,
    prNumber: number,
  ): Promise<PullRequestMetadata>;
  listPullRequestFiles(
    installationId: bigint,
    fullName: string,
    prNumber: number,
  ): Promise<PullRequestFile[]>;
  downloadTarball(
    installationId: bigint,
    fullName: string,
    ref: string,
    maxBytes?: number,
  ): Promise<TarballDownloadResult>;
  checkUserRepositoryAccess(
    installationId: bigint,
    fullName: string,
    username: string,
  ): Promise<boolean>;
  listPullRequestReviews(
    installationId: bigint,
    fullName: string,
    prNumber: number,
  ): Promise<PullRequestReviewRecord[]>;
  listPullRequestReviewComments(
    installationId: bigint,
    fullName: string,
    prNumber: number,
  ): Promise<PullRequestReviewCommentRecord[]>;
  createPullRequestReview(
    installationId: bigint,
    fullName: string,
    prNumber: number,
    input: CreatePullRequestReviewInput,
  ): Promise<{ id: number }>;
}

let cachedApp: App | null = null;
let cachedAppKey: string | null = null;

function getGitHubApp(): App {
  const config = getConfig();
  if (!config.githubAppId || !config.githubAppPrivateKeyBase64) {
    throw new Error('GitHub App ID or private key is not configured.');
  }

  const cacheKey = `${config.githubAppId}:${config.githubAppPrivateKeyBase64}`;
  if (cachedApp && cachedAppKey === cacheKey) {
    return cachedApp;
  }

  const privateKey = Buffer.from(config.githubAppPrivateKeyBase64, 'base64').toString('utf8');
  cachedApp = new App({
    appId: config.githubAppId,
    privateKey,
  });
  cachedAppKey = cacheKey;
  return cachedApp;
}

function splitFullName(fullName: string): { owner: string; repo: string } {
  const parts = fullName.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository full name: ${fullName}`);
  }
  return { owner: parts[0], repo: parts[1] };
}

export const githubAppClient: GitHubAppClient = {
  async getPullRequest(installationId, fullName, prNumber) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const { data } = await octokit.rest.pulls.get({
      owner,
      repo,
      pull_number: prNumber,
    });

    return {
      headSha: data.head.sha,
      baseSha: data.base.sha,
      title: data.title,
      htmlUrl: data.html_url,
      draft: Boolean(data.draft),
      state: data.state,
    };
  },

  async listPullRequestFiles(installationId, fullName, prNumber) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });

    return files.map((file) => ({
      filename: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      ...(file.patch !== undefined ? { patch: file.patch } : {}),
    }));
  },

  async downloadTarball(installationId, fullName, ref, maxBytes = 25 * 1024 * 1024) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const response = await octokit.request(
      'GET /repos/{owner}/{repo}/tarball/{ref}',
      {
        owner,
        repo,
        ref,
        request: {
          parseSuccessResponseBody: false,
        },
      },
    );

    const contentLengthHeader = response.headers['content-length'];
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        const body = response.data as ReadableStream<Uint8Array> | null;
        await body?.cancel?.();
        return { data: new Uint8Array(0), exceededLimit: true };
      }
    }

    const raw = response.data as unknown;
    if (raw instanceof ArrayBuffer) {
      if (raw.byteLength > maxBytes) {
        return { data: new Uint8Array(0), exceededLimit: true };
      }
      return { data: new Uint8Array(raw), exceededLimit: false };
    }
    if (raw instanceof Uint8Array) {
      if (raw.byteLength > maxBytes) {
        return { data: new Uint8Array(0), exceededLimit: true };
      }
      return { data: raw, exceededLimit: false };
    }

    const stream = raw as ReadableStream<Uint8Array> | null;
    if (!stream || typeof stream.getReader !== 'function') {
      return { data: new Uint8Array(0), exceededLimit: false };
    }

    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          return { data: new Uint8Array(0), exceededLimit: true };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    return {
      data: Buffer.concat(chunks, totalBytes),
      exceededLimit: false,
    };
  },

  async checkUserRepositoryAccess(installationId, fullName, username) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    try {
      const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
        owner,
        repo,
        username,
      });
      return data.permission !== 'none';
    } catch (err) {
      if (err instanceof RequestError && (err.status === 404 || err.status === 403)) {
        return false;
      }
      throw err;
    }
  },

  async listPullRequestReviews(installationId, fullName, prNumber) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });
    return reviews.map((r) => ({
      id: Number(r.id),
      body: r.body ?? '',
    }));
  },

  async listPullRequestReviewComments(installationId, fullName, prNumber) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });
    return comments.map((c) => ({
      id: Number(c.id),
      body: c.body ?? '',
      path: c.path,
    }));
  },

  async createPullRequestReview(installationId, fullName, prNumber, input) {
    const app = getGitHubApp();
    const octokit = await app.getInstallationOctokit(Number(installationId));
    const { owner, repo } = splitFullName(fullName);
    const { data } = await octokit.rest.pulls.createReview({
      owner,
      repo,
      pull_number: prNumber,
      commit_id: input.commitId,
      body: input.body,
      event: 'COMMENT',
      comments: input.comments,
    });
    return { id: Number(data.id) };
  },
};
