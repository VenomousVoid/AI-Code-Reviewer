import type { RepositoryDto } from '@shared/schemas.ts';
import { getPrisma } from '../../infra/database.ts';
import type {
  GitHubInstallationInfo,
  GitHubRepositoryInfo,
} from '../github/github.client.ts';

export interface SyncInstallationRecord {
  installation: GitHubInstallationInfo;
  repositories: GitHubRepositoryInfo[];
}

function mapRepositoryDto(row: {
  id: string;
  githubRepoId: bigint;
  fullName: string;
  isPrivate: boolean;
  enabled: boolean;
  autoPublish: boolean;
  consentAt: Date | null;
  reviewOwner: { login: string } | null;
  userRepositories: Array<{ isAdmin: boolean }>;
}): RepositoryDto {
  return {
    id: row.id,
    githubRepoId: row.githubRepoId.toString(),
    fullName: row.fullName,
    isPrivate: row.isPrivate,
    enabled: row.enabled,
    autoPublish: row.autoPublish,
    isAdmin: row.userRepositories[0]?.isAdmin ?? false,
    consentAt: row.consentAt ? row.consentAt.toISOString() : null,
    reviewOwnerLogin: row.reviewOwner?.login ?? null,
  };
}

export const repositoriesRepository = {
  async replaceUserInstallationsAndRepositories(
    userId: string,
    records: SyncInstallationRecord[],
  ): Promise<void> {
    const prisma = getPrisma();

    await prisma.$transaction(async (tx) => {
      const installationIds: string[] = [];
      const repoEntries: Array<{ repositoryId: string; isAdmin: boolean }> = [];

      for (const item of records) {
        const inst = await tx.installation.upsert({
          where: { githubInstallationId: item.installation.id },
          update: {
            accountLogin: item.installation.accountLogin,
            accountType: item.installation.accountType,
            suspendedAt: item.installation.suspendedAt,
            deletedAt: null,
          },
          create: {
            githubInstallationId: item.installation.id,
            accountLogin: item.installation.accountLogin,
            accountType: item.installation.accountType,
            suspendedAt: item.installation.suspendedAt,
          },
        });
        installationIds.push(inst.id);

        for (const repo of item.repositories) {
          const savedRepo = await tx.repository.upsert({
            where: { githubRepoId: repo.id },
            update: {
              installationId: inst.id,
              fullName: repo.fullName,
              isPrivate: repo.isPrivate,
              removedAt: null,
            },
            create: {
              githubRepoId: repo.id,
              installationId: inst.id,
              fullName: repo.fullName,
              isPrivate: repo.isPrivate,
            },
          });
          repoEntries.push({
            repositoryId: savedRepo.id,
            isAdmin: repo.isAdmin,
          });
        }
      }

      await tx.userInstallation.deleteMany({ where: { userId } });
      if (installationIds.length > 0) {
        await tx.userInstallation.createMany({
          data: installationIds.map((installationId) => ({
            userId,
            installationId,
          })),
          skipDuplicates: true,
        });
      }

      await tx.userRepository.deleteMany({ where: { userId } });
      if (repoEntries.length > 0) {
        await tx.userRepository.createMany({
          data: repoEntries.map((entry) => ({
            userId,
            repositoryId: entry.repositoryId,
            isAdmin: entry.isAdmin,
          })),
          skipDuplicates: true,
        });
      }
    });
  },

  async listForUser(userId: string): Promise<RepositoryDto[]> {
    const prisma = getPrisma();
    const rows = await prisma.repository.findMany({
      where: {
        removedAt: null,
        userRepositories: {
          some: { userId },
        },
      },
      include: {
        reviewOwner: {
          select: { login: true },
        },
        userRepositories: {
          where: { userId },
          select: { isAdmin: true },
        },
      },
      orderBy: { fullName: 'asc' },
    });

    return rows.map(mapRepositoryDto);
  },

  async findScopedForUser(userId: string, repositoryId: string) {
    const prisma = getPrisma();
    return prisma.repository.findFirst({
      where: {
        id: repositoryId,
        removedAt: null,
        userRepositories: {
          some: { userId },
        },
      },
      include: {
        reviewOwner: {
          select: { login: true },
        },
        userRepositories: {
          where: { userId },
          select: { isAdmin: true },
        },
      },
    });
  },

  async updateSettings(
    userId: string,
    repositoryId: string,
    data: {
      enabled?: boolean;
      autoPublish?: boolean;
      reviewOwnerId?: string;
      consentAt?: Date;
    },
  ): Promise<RepositoryDto> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      const updated = await tx.repository.updateMany({
        where: {
          id: repositoryId,
          removedAt: null,
          userRepositories: {
            some: {
              userId,
              isAdmin: true,
            },
          },
        },
        data,
      });

      if (updated.count === 0) {
        throw new Error(`Repository ${repositoryId} not found or user is not admin.`);
      }

      const row = await tx.repository.findFirstOrThrow({
        where: {
          id: repositoryId,
          removedAt: null,
          userRepositories: {
            some: { userId },
          },
        },
        include: {
          reviewOwner: {
            select: { login: true },
          },
          userRepositories: {
            where: { userId },
            select: { isAdmin: true },
          },
        },
      });

      return mapRepositoryDto(row);
    });
  },

  async countEnabledForUser(userId: string): Promise<number> {
    const prisma = getPrisma();
    return prisma.repository.count({
      where: {
        enabled: true,
        removedAt: null,
        userRepositories: {
          some: { userId },
        },
      },
    });
  },
};
