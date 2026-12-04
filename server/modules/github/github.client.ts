import { Octokit } from 'octokit';
import { getConfig } from '../../config.ts';

export interface GitHubUserProfile {
  id: bigint;
  login: string;
  avatarUrl: string | null;
}

export interface GitHubInstallationInfo {
  id: bigint;
  accountLogin: string;
  accountType: string;
  suspendedAt: Date | null;
}

export interface GitHubRepositoryInfo {
  id: bigint;
  fullName: string;
  isPrivate: boolean;
  isAdmin: boolean;
}

export interface GitHubUserClient {
  exchangeOAuthCode(code: string, redirectUri: string): Promise<string>;
  getAuthenticatedUser(userToken: string): Promise<GitHubUserProfile>;
  listUserInstallations(userToken: string): Promise<GitHubInstallationInfo[]>;
  listInstallationRepositories(
    userToken: string,
    installationId: bigint,
  ): Promise<GitHubRepositoryInfo[]>;
}

export const githubUserClient: GitHubUserClient = {
  async exchangeOAuthCode(code: string, redirectUri: string): Promise<string> {
    const config = getConfig();
    if (!config.githubAppClientId || !config.githubAppClientSecret) {
      throw new Error('GitHub App OAuth credentials are not configured.');
    }

    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: config.githubAppClientId,
        client_secret: config.githubAppClientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      throw new Error(`GitHub OAuth token exchange failed with status ${response.status}.`);
    }

    const data = (await response.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };

    if (!data.access_token) {
      throw new Error(data.error_description || data.error || 'GitHub did not return an access token.');
    }

    return data.access_token;
  },

  async getAuthenticatedUser(userToken: string): Promise<GitHubUserProfile> {
    const octokit = new Octokit({ auth: userToken });
    const { data } = await octokit.rest.users.getAuthenticated();
    return {
      id: BigInt(data.id),
      login: data.login,
      avatarUrl: data.avatar_url ?? null,
    };
  },

  async listUserInstallations(userToken: string): Promise<GitHubInstallationInfo[]> {
    const octokit = new Octokit({ auth: userToken });
    const installations = await octokit.paginate(
      octokit.rest.apps.listInstallationsForAuthenticatedUser,
      { per_page: 100 },
    );

    return installations.map((inst) => {
      const account = inst.account;
      const accountLogin =
        account && 'login' in account
          ? account.login
          : account && 'slug' in account
            ? account.slug
            : 'unknown';
      const accountType =
        account && 'type' in account ? String(account.type) : 'Organization';

      return {
        id: BigInt(inst.id),
        accountLogin,
        accountType,
        suspendedAt: inst.suspended_at ? new Date(inst.suspended_at) : null,
      };
    });
  },

  async listInstallationRepositories(
    userToken: string,
    installationId: bigint,
  ): Promise<GitHubRepositoryInfo[]> {
    const octokit = new Octokit({ auth: userToken });
    const repos = await octokit.paginate(
      octokit.rest.apps.listInstallationReposForAuthenticatedUser,
      {
        installation_id: Number(installationId),
        per_page: 100,
      },
    );

    return repos.map((repo) => ({
      id: BigInt(repo.id),
      fullName: repo.full_name,
      isPrivate: Boolean(repo.private),
      isAdmin: Boolean(repo.permissions?.admin),
    }));
  },
};
