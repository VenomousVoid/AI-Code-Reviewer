import { getPrisma } from '../../infra/database.ts';

export interface UpsertUserInput {
  githubId: bigint;
  login: string;
  avatarUrl: string | null;
}

export interface CreateSessionInput {
  tokenHash: string;
  userId: string;
  tokenCiphertext: string;
  tokenIv: string;
  tokenAuthTag: string;
  keyVersion: number;
  expiresAt: Date;
}

export const authRepository = {
  async upsertUser(input: UpsertUserInput) {
    const prisma = getPrisma();
    return prisma.user.upsert({
      where: { githubId: input.githubId },
      update: {
        login: input.login,
        avatarUrl: input.avatarUrl,
      },
      create: {
        githubId: input.githubId,
        login: input.login,
        avatarUrl: input.avatarUrl,
      },
    });
  },

  async createSession(input: CreateSessionInput) {
    const prisma = getPrisma();
    return prisma.session.create({
      data: input,
    });
  },

  async findActiveSessionWithUser(tokenHash: string) {
    const prisma = getPrisma();
    return prisma.session.findFirst({
      where: {
        tokenHash,
        expiresAt: { gt: new Date() },
      },
      include: {
        user: {
          include: {
            providerKey: {
              select: {
                last4: true,
              },
            },
          },
        },
      },
    });
  },

  async deleteSessionByTokenHash(tokenHash: string) {
    const prisma = getPrisma();
    await prisma.session.deleteMany({
      where: { tokenHash },
    });
  },

  async findUserWithKeyById(userId: string) {
    const prisma = getPrisma();
    return prisma.user.findUnique({
      where: { id: userId },
      include: {
        providerKey: {
          select: {
            last4: true,
          },
        },
      },
    });
  },
};
