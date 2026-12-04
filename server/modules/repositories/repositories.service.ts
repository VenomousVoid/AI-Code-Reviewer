import type { RepositoryDto, UpdateRepositoryBody } from '@shared/schemas.ts';
import { AppError } from '../../infra/errors.ts';
import { githubUserClient, type GitHubUserClient } from '../github/github.client.ts';
import { settingsRepository } from '../settings/settings.repository.ts';
import {
  repositoriesRepository,
  type SyncInstallationRecord,
} from './repositories.repository.ts';

export function createRepositoriesService(ghClient: GitHubUserClient = githubUserClient) {
  return {
    async syncForUser(userId: string, githubUserToken: string): Promise<RepositoryDto[]> {
      const installations = await ghClient.listUserInstallations(githubUserToken);
      const records: SyncInstallationRecord[] = [];

      for (const installation of installations) {
        const repositories = await ghClient.listInstallationRepositories(
          githubUserToken,
          installation.id,
        );
        records.push({ installation, repositories });
      }

      await repositoriesRepository.replaceUserInstallationsAndRepositories(userId, records);
      return repositoriesRepository.listForUser(userId);
    },

    async listForUser(userId: string): Promise<RepositoryDto[]> {
      return repositoriesRepository.listForUser(userId);
    },

    async updateSettings(
      userId: string,
      repositoryId: string,
      input: UpdateRepositoryBody,
    ): Promise<RepositoryDto> {
      const repo = await repositoriesRepository.findScopedForUser(userId, repositoryId);
      if (!repo) {
        throw new AppError(404, 'NOT_FOUND', 'Repository not found.');
      }

      const isAdmin = repo.userRepositories[0]?.isAdmin ?? false;
      if (!isAdmin) {
        throw new AppError(
          403,
          'ADMIN_REQUIRED',
          'Only repository administrators can modify review settings.',
        );
      }

      const updateData: {
        enabled?: boolean;
        autoPublish?: boolean;
        reviewOwnerId?: string;
        consentAt?: Date;
      } = {};

      if (input.enabled !== undefined) {
        if (input.enabled) {
          const providerKey = await settingsRepository.findByUserId(userId);
          if (!providerKey) {
            throw new AppError(
              400,
              'MISSING_GEMINI_KEY',
              'Save a Gemini API key in Settings before enabling a repository.',
            );
          }

          if (!repo.consentAt && input.consentAccepted !== true) {
            throw new AppError(
              400,
              'CONSENT_REQUIRED',
              'Explicit consent is required before enabling automated pull request reviews.',
            );
          }

          updateData.enabled = true;
          updateData.reviewOwnerId = userId;
          if (!repo.consentAt) {
            updateData.consentAt = new Date();
          }
        } else {
          updateData.enabled = false;
        }
      }

      if (input.autoPublish !== undefined) {
        updateData.autoPublish = input.autoPublish;
      }

      return repositoriesRepository.updateSettings(userId, repositoryId, updateData);
    },

    async countEnabledForUser(userId: string): Promise<number> {
      return repositoriesRepository.countEnabledForUser(userId);
    },
  };
}

export const repositoriesService = createRepositoriesService();
