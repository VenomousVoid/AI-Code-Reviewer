import { getPrisma } from '../../infra/database.ts';

export interface UpsertProviderKeyInput {
  userId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  last4: string;
}

export const settingsRepository = {
  async findByUserId(userId: string) {
    const prisma = getPrisma();
    return prisma.providerKey.findUnique({
      where: { userId },
    });
  },

  async upsertForUser(input: UpsertProviderKeyInput) {
    const prisma = getPrisma();
    return prisma.providerKey.upsert({
      where: { userId: input.userId },
      update: {
        ciphertext: input.ciphertext,
        iv: input.iv,
        authTag: input.authTag,
        keyVersion: input.keyVersion,
        last4: input.last4,
      },
      create: input,
    });
  },

  async deleteForUser(userId: string) {
    const prisma = getPrisma();
    await prisma.providerKey.deleteMany({
      where: { userId },
    });
  },
};
