import { Prisma } from '../../generated/prisma/client.ts';
import { getPrisma } from '../../infra/database.ts';

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

export interface EnqueuePullRequestJobInput {
  deliveryId: string;
  event: string;
  action: string;
  githubInstallationId: bigint;
  githubRepoId: bigint;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  headSha: string;
  baseSha: string;
}

export type EnqueuePullRequestResult =
  | { duplicate: true; queued: false }
  | { duplicate: false; queued: false; reason: string }
  | { duplicate: false; queued: true; jobId: string };

export const webhookRepository = {
  async recordDeliveryOnly(
    deliveryId: string,
    event: string,
    action: string | null,
  ): Promise<{ duplicate: boolean }> {
    const prisma = getPrisma();
    try {
      await prisma.webhookDelivery.create({
        data: { deliveryId, event, action },
      });
      return { duplicate: false };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { duplicate: true };
      }
      throw err;
    }
  },

  async enqueuePullRequestJob(
    input: EnqueuePullRequestJobInput,
  ): Promise<EnqueuePullRequestResult> {
    const prisma = getPrisma();
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.webhookDelivery.create({
          data: {
            deliveryId: input.deliveryId,
            event: input.event,
            action: input.action,
          },
        });

        const repository = await tx.repository.findUnique({
          where: { githubRepoId: input.githubRepoId },
          include: { installation: true },
        });

        if (
          !repository ||
          repository.removedAt !== null ||
          !repository.enabled ||
          repository.installation.githubInstallationId !== input.githubInstallationId ||
          repository.installation.deletedAt !== null ||
          repository.installation.suspendedAt !== null
        ) {
          return {
            duplicate: false,
            queued: false,
            reason: 'repository_or_installation_inactive',
          };
        }

        await tx.reviewJob.updateMany({
          where: {
            repositoryId: repository.id,
            prNumber: input.prNumber,
            headSha: { not: input.headSha },
            status: {
              in: ['QUEUED', 'FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'],
            },
          },
          data: {
            status: 'SUPERSEDED',
            lockedAt: null,
          },
        });

        const existing = await tx.reviewJob.findUnique({
          where: {
            repositoryId_prNumber_headSha: {
              repositoryId: repository.id,
              prNumber: input.prNumber,
              headSha: input.headSha,
            },
          },
        });

        if (existing) {
          const updated = await tx.reviewJob.update({
            where: { id: existing.id },
            data: {
              prTitle: input.prTitle,
              prUrl: input.prUrl,
              baseSha: input.baseSha,
              ...(existing.status === 'SUPERSEDED'
                ? {
                    status: 'QUEUED',
                    publishStatus: repository.autoPublish ? 'PENDING' : 'DISABLED',
                    lockedAt: null,
                    errorCode: null,
                    errorMessage: null,
                    nextRunAt: new Date(),
                  }
                : {}),
            },
          });

          return {
            duplicate: false,
            queued: updated.status === 'QUEUED',
            jobId: updated.id,
          } as EnqueuePullRequestResult;
        }

        const created = await tx.reviewJob.create({
          data: {
            repositoryId: repository.id,
            prNumber: input.prNumber,
            prTitle: input.prTitle,
            prUrl: input.prUrl,
            headSha: input.headSha,
            baseSha: input.baseSha,
            status: 'QUEUED',
            publishStatus: repository.autoPublish ? 'PENDING' : 'DISABLED',
            attempts: 0,
            maxAttempts: 3,
            nextRunAt: new Date(),
            metrics: {},
            coverage: {},
          },
        });

        return {
          duplicate: false,
          queued: true,
          jobId: created.id,
        };
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { duplicate: true, queued: false };
      }
      throw err;
    }
  },

  async handleInstallationEvent(input: {
    deliveryId: string;
    action: string;
    githubInstallationId: bigint;
  }): Promise<{ duplicate: boolean }> {
    const prisma = getPrisma();
    try {
      await prisma.$transaction(async (tx) => {
        await tx.webhookDelivery.create({
          data: {
            deliveryId: input.deliveryId,
            event: 'installation',
            action: input.action,
          },
        });

        const inst = await tx.installation.findUnique({
          where: { githubInstallationId: input.githubInstallationId },
        });
        if (!inst) return;

        if (input.action === 'deleted') {
          await tx.installation.update({
            where: { id: inst.id },
            data: { deletedAt: new Date() },
          });
          await tx.repository.updateMany({
            where: { installationId: inst.id },
            data: { enabled: false, removedAt: new Date() },
          });
        } else if (input.action === 'suspend') {
          await tx.installation.update({
            where: { id: inst.id },
            data: { suspendedAt: new Date() },
          });
        } else if (input.action === 'unsuspend') {
          await tx.installation.update({
            where: { id: inst.id },
            data: { suspendedAt: null },
          });
        }
      });

      return { duplicate: false };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { duplicate: true };
      }
      throw err;
    }
  },

  async handleInstallationRepositoriesEvent(input: {
    deliveryId: string;
    action: string;
    githubInstallationId: bigint;
    added: Array<{ id: bigint; fullName: string; isPrivate: boolean }>;
    removedIds: bigint[];
  }): Promise<{ duplicate: boolean }> {
    const prisma = getPrisma();
    try {
      await prisma.$transaction(async (tx) => {
        await tx.webhookDelivery.create({
          data: {
            deliveryId: input.deliveryId,
            event: 'installation_repositories',
            action: input.action,
          },
        });

        const inst = await tx.installation.findUnique({
          where: { githubInstallationId: input.githubInstallationId },
        });
        if (!inst) return;

        if (input.removedIds.length > 0) {
          await tx.repository.updateMany({
            where: {
              installationId: inst.id,
              githubRepoId: { in: input.removedIds },
            },
            data: {
              removedAt: new Date(),
              enabled: false,
            },
          });
        }

        for (const repo of input.added) {
          await tx.repository.upsert({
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
        }
      });

      return { duplicate: false };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { duplicate: true };
      }
      throw err;
    }
  },
};
