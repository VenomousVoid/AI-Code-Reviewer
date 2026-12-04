import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { resetConfigForTests } from '../server/config.ts';
import { AppError } from '../server/infra/errors.ts';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from '../server/modules/auth/auth.middleware.ts';
import { authRepository } from '../server/modules/auth/auth.repository.ts';
import { createAuthService } from '../server/modules/auth/auth.service.ts';
import { repositoriesRepository } from '../server/modules/repositories/repositories.repository.ts';
import { createRepositoriesService } from '../server/modules/repositories/repositories.service.ts';
import { settingsRepository } from '../server/modules/settings/settings.repository.ts';
import { createSettingsService } from '../server/modules/settings/settings.service.ts';

const MASTER_KEY = crypto.randomBytes(32).toString('base64');
const APP_ORIGIN = 'http://localhost:3000';

function setConfiguredEnv() {
  process.env.NODE_ENV = 'test';
  process.env.APP_URL = APP_ORIGIN;
  process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/db';
  process.env.DIRECT_URL = 'postgres://user:pass@localhost:5432/db';
  process.env.GITHUB_APP_ID = '12345';
  process.env.GITHUB_APP_SLUG = 'ai-code-reviewer';
  process.env.GITHUB_APP_CLIENT_ID = 'Iv1.testclient';
  process.env.GITHUB_APP_CLIENT_SECRET = 'test-client-secret';
  process.env.GITHUB_APP_PRIVATE_KEY_BASE64 = Buffer.from('pem').toString('base64');
  process.env.GITHUB_WEBHOOK_SECRET = 'whsec';
  process.env.ENCRYPTION_KEY = MASTER_KEY;
  resetConfigForTests();
}

describe('auth state, repository isolation, and key/consent gates', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    setConfiguredEnv();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    resetConfigForTests();
  });

  it('rejects OAuth callback when state cookie does not match query state', async () => {
    const authService = createAuthService();
    const app = createApp({ authServiceOverride: authService });

    const res = await request(app)
      .get('/api/auth/github/callback?code=gh_code_123&state=attacker_state')
      .set('Cookie', [`${OAUTH_STATE_COOKIE_NAME}=expected_state`]);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_OAUTH_STATE');
  });

  it('blocks mutating requests whose Origin header does not match APP_URL', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'https://evil.example.com');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_ORIGIN_MISMATCH');
  });

  it('prevents user A from reading or modifying user B repositories (404)', async () => {
    const repoStore = [
      {
        id: 'repo_a',
        githubRepoId: 1001n,
        fullName: 'alice/app',
        isPrivate: true,
        enabled: false,
        autoPublish: true,
        consentAt: null as Date | null,
        reviewOwnerId: null as string | null,
        reviewOwner: null as { login: string } | null,
        owners: new Map<string, boolean>([['user_a', true]]),
      },
      {
        id: 'repo_b',
        githubRepoId: 2002n,
        fullName: 'bob/secret-repo',
        isPrivate: true,
        enabled: true,
        autoPublish: true,
        consentAt: new Date(),
        reviewOwnerId: 'user_b',
        reviewOwner: { login: 'bob' },
        owners: new Map<string, boolean>([['user_b', true]]),
      },
    ];

    vi.spyOn(authRepository, 'findActiveSessionWithUser').mockImplementation(
      async (tokenHash: string) => {
        if (tokenHash === crypto.createHash('sha256').update('token-a').digest('hex')) {
          const { encryptSecret } = await import('../server/infra/crypto.ts');
          const enc = encryptSecret(
            'ghu_alice',
            { userId: 'user_a', keyVersion: 1, purpose: 'github_session' },
            MASTER_KEY,
          );
          return {
            id: 'sess_a',
            tokenHash,
            userId: 'user_a',
            tokenCiphertext: enc.ciphertext,
            tokenIv: enc.iv,
            tokenAuthTag: enc.authTag,
            keyVersion: 1,
            expiresAt: new Date(Date.now() + 60_000),
            createdAt: new Date(),
            user: {
              id: 'user_a',
              githubId: 101n,
              login: 'alice',
              avatarUrl: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              providerKey: null,
            },
          };
        }
        return null;
      },
    );

    vi.spyOn(repositoriesRepository, 'listForUser').mockImplementation(async (userId) => {
      return repoStore
        .filter((r) => r.owners.has(userId))
        .map((r) => ({
          id: r.id,
          githubRepoId: r.githubRepoId.toString(),
          fullName: r.fullName,
          isPrivate: r.isPrivate,
          enabled: r.enabled,
          autoPublish: r.autoPublish,
          isAdmin: r.owners.get(userId) ?? false,
          consentAt: r.consentAt ? r.consentAt.toISOString() : null,
          reviewOwnerLogin: r.reviewOwner?.login ?? null,
        }));
    });

    vi.spyOn(repositoriesRepository, 'findScopedForUser').mockImplementation(
      async (userId, repoId) => {
        const found = repoStore.find((r) => r.id === repoId && r.owners.has(userId));
        if (!found) return null;
        return {
          id: found.id,
          githubRepoId: found.githubRepoId,
          installationId: 'inst_1',
          fullName: found.fullName,
          isPrivate: found.isPrivate,
          enabled: found.enabled,
          autoPublish: found.autoPublish,
          reviewOwnerId: found.reviewOwnerId,
          consentAt: found.consentAt,
          removedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          reviewOwner: found.reviewOwner,
          userRepositories: [{ isAdmin: found.owners.get(userId) ?? false }],
        };
      },
    );

    const authService = createAuthService();
    const repoService = createRepositoriesService();

    // Stub authService.authenticateSession via spy? Better: spy was on authRepository so real authService works!
    // Make sure app uses same services
    const app = createApp({
      authServiceOverride: authService,
      repositoriesServiceOverride: repoService,
    });

    // User A can fetch GET /api/me, unauthenticated gets 401
    const unauthMe = await request(app).get('/api/me');
    expect(unauthMe.status).toBe(401);

    const meRes = await request(app)
      .get('/api/me')
      .set('Cookie', [`${SESSION_COOKIE_NAME}=token-a`]);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toMatchObject({
      id: 'user_a',
      login: 'alice',
      hasGeminiKey: false,
      geminiKeyLast4: null,
    });

    // User A sees only Alice's repo
    const listRes = await request(app)
      .get('/api/repositories')
      .set('Cookie', [`${SESSION_COOKIE_NAME}=token-a`]);

    expect(listRes.status).toBe(200);
    expect(listRes.body.repositories).toHaveLength(1);
    expect(listRes.body.repositories[0].fullName).toBe('alice/app');

    // User A trying to modify User B's repo gets 404
    const patchOtherRes = await request(app)
      .patch('/api/repositories/repo_b')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', [`${SESSION_COOKIE_NAME}=token-a`])
      .send({ enabled: false });

    expect(patchOtherRes.status).toBe(404);
  });

  it('blocks enabling a repository when Gemini key or consent is missing, then succeeds once both exist', async () => {
    let hasKey = false;
    let consentAt: Date | null = null;
    let enabled = false;

    vi.spyOn(repositoriesRepository, 'findScopedForUser').mockImplementation(async () => ({
      id: 'repo_a',
      githubRepoId: 1001n,
      installationId: 'inst_1',
      fullName: 'alice/app',
      isPrivate: true,
      enabled,
      autoPublish: true,
      reviewOwnerId: null,
      consentAt,
      removedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reviewOwner: null,
      userRepositories: [{ isAdmin: true }],
    }));

    vi.spyOn(settingsRepository, 'findByUserId').mockImplementation(async () => {
      if (!hasKey) return null;
      return {
        id: 'pk_1',
        userId: 'user_a',
        ciphertext: 'cipher',
        iv: 'iv',
        authTag: 'tag',
        keyVersion: 1,
        last4: '7890',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });

    vi.spyOn(repositoriesRepository, 'updateSettings').mockImplementation(
      async (_userId, _repoId, data) => {
        if (data.enabled !== undefined) enabled = data.enabled;
        if (data.consentAt) consentAt = data.consentAt;
        return {
          id: 'repo_a',
          githubRepoId: '1001',
          fullName: 'alice/app',
          isPrivate: true,
          enabled,
          autoPublish: data.autoPublish ?? true,
          isAdmin: true,
          consentAt: consentAt ? consentAt.toISOString() : null,
          reviewOwnerLogin: 'alice',
        };
      },
    );

    const repoService = createRepositoriesService();

    // Missing Gemini key blocks enabling
    await expect(
      repoService.updateSettings('user_a', 'repo_a', {
        enabled: true,
        consentAccepted: true,
      }),
    ).rejects.toMatchObject<Partial<AppError>>({
      statusCode: 400,
      code: 'MISSING_GEMINI_KEY',
    });

    // With key saved, missing consent still blocks enabling
    hasKey = true;
    await expect(
      repoService.updateSettings('user_a', 'repo_a', {
        enabled: true,
        consentAccepted: false,
      }),
    ).rejects.toMatchObject<Partial<AppError>>({
      statusCode: 400,
      code: 'CONSENT_REQUIRED',
    });

    // With both key and consent, enabling succeeds
    const updated = await repoService.updateSettings('user_a', 'repo_a', {
      enabled: true,
      consentAccepted: true,
    });
    expect(updated.enabled).toBe(true);
    expect(updated.consentAt).not.toBeNull();
  });

  it('validates Gemini key before saving and returns only last4', async () => {
    let storedLast4: string | null = null;

    vi.spyOn(settingsRepository, 'upsertForUser').mockImplementation(async (input) => {
      storedLast4 = input.last4;
      return {
        id: 'pk_1',
        userId: input.userId,
        ciphertext: input.ciphertext,
        iv: input.iv,
        authTag: input.authTag,
        keyVersion: input.keyVersion,
        last4: input.last4,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });

    const failingSettingsService = createSettingsService(async () => {
      throw new AppError(400, 'INVALID_GEMINI_KEY', 'Rejected');
    });

    await expect(
      failingSettingsService.saveGeminiKey('user_a', 'bad-key-123456'),
    ).rejects.toMatchObject({ code: 'INVALID_GEMINI_KEY' });
    expect(storedLast4).toBeNull();

    const okSettingsService = createSettingsService(async () => undefined);
    const saved = await okSettingsService.saveGeminiKey('user_a', 'AIzaSyTestKeyValue9876');
    expect(saved).toMatchObject({
      hasKey: true,
      last4: '9876',
    });
    expect(storedLast4).toBe('9876');
  });
});
