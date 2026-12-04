import type { UserDto } from '@shared/schemas.ts';
import { getConfig } from '../../config.ts';
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  sha256Hex,
  timingSafeEqualStrings,
} from '../../infra/crypto.ts';
import { AppError } from '../../infra/errors.ts';
import { githubUserClient, type GitHubUserClient } from '../github/github.client.ts';
import { createRepositoriesService } from '../repositories/repositories.service.ts';
import { authRepository } from './auth.repository.ts';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export interface AuthenticatedContext {
  userId: string;
  githubId: string;
  login: string;
  avatarUrl: string | null;
  hasGeminiKey: boolean;
  geminiKeyLast4: string | null;
  githubToken: string;
}

export function createAuthService(ghClient: GitHubUserClient = githubUserClient) {
  const repoService = createRepositoriesService(ghClient);

  return {
    createLoginRedirect(): { url: string; state: string } {
      const config = getConfig();
      if (!config.configured || !config.githubAppClientId || !config.appUrl) {
        throw new AppError(503, 'SERVER_NOT_CONFIGURED', 'Server is not configured.');
      }

      const state = generateRandomToken(24);
      const redirectUri = `${new URL(config.appUrl).origin}/api/auth/github/callback`;
      const params = new URLSearchParams({
        client_id: config.githubAppClientId,
        redirect_uri: redirectUri,
        state,
      });

      return {
        url: `https://github.com/login/oauth/authorize?${params.toString()}`,
        state,
      };
    },

    async handleCallback(params: {
      code: string;
      state: string;
      expectedState: string | undefined;
    }): Promise<{ sessionToken: string; expiresAt: Date }> {
      const config = getConfig();
      if (!config.configured || !config.encryptionKey || !config.appUrl) {
        throw new AppError(503, 'SERVER_NOT_CONFIGURED', 'Server is not configured.');
      }

      if (!params.expectedState || !timingSafeEqualStrings(params.state, params.expectedState)) {
        throw new AppError(400, 'INVALID_OAUTH_STATE', 'Invalid or expired OAuth state.');
      }

      const redirectUri = `${new URL(config.appUrl).origin}/api/auth/github/callback`;
      const githubToken = await ghClient.exchangeOAuthCode(params.code, redirectUri);
      const profile = await ghClient.getAuthenticatedUser(githubToken);

      const user = await authRepository.upsertUser({
        githubId: profile.id,
        login: profile.login,
        avatarUrl: profile.avatarUrl,
      });

      await repoService.syncForUser(user.id, githubToken);

      const sessionToken = generateRandomToken(32);
      const tokenHash = sha256Hex(sessionToken);
      const keyVersion = 1;
      const encryptedToken = encryptSecret(
        githubToken,
        { userId: user.id, keyVersion, purpose: 'github_session' },
        config.encryptionKey,
      );
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

      await authRepository.createSession({
        tokenHash,
        userId: user.id,
        tokenCiphertext: encryptedToken.ciphertext,
        tokenIv: encryptedToken.iv,
        tokenAuthTag: encryptedToken.authTag,
        keyVersion,
        expiresAt,
      });

      return { sessionToken, expiresAt };
    },

    async authenticateSession(sessionToken: string): Promise<AuthenticatedContext | null> {
      const config = getConfig();
      if (!config.encryptionKey) {
        return null;
      }

      const tokenHash = sha256Hex(sessionToken);
      const session = await authRepository.findActiveSessionWithUser(tokenHash);
      if (!session) {
        return null;
      }

      const githubToken = decryptSecret(
        {
          ciphertext: session.tokenCiphertext,
          iv: session.tokenIv,
          authTag: session.tokenAuthTag,
        },
        {
          userId: session.userId,
          keyVersion: session.keyVersion,
          purpose: 'github_session',
        },
        config.encryptionKey,
      );

      return {
        userId: session.user.id,
        githubId: session.user.githubId.toString(),
        login: session.user.login,
        avatarUrl: session.user.avatarUrl,
        hasGeminiKey: Boolean(session.user.providerKey),
        geminiKeyLast4: session.user.providerKey?.last4 ?? null,
        githubToken,
      };
    },

    async logout(sessionToken: string | undefined): Promise<void> {
      if (!sessionToken) return;
      const tokenHash = sha256Hex(sessionToken);
      await authRepository.deleteSessionByTokenHash(tokenHash);
    },

    toUserDto(ctx: AuthenticatedContext): UserDto {
      return {
        id: ctx.userId,
        githubId: ctx.githubId,
        login: ctx.login,
        avatarUrl: ctx.avatarUrl,
        hasGeminiKey: ctx.hasGeminiKey,
        geminiKeyLast4: ctx.geminiKeyLast4,
      };
    },
  };
}

export const authService = createAuthService();
