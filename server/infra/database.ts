import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { getConfig } from '../config.ts';
import { PrismaClient } from '../generated/prisma/client.ts';

let pool: pg.Pool | null = null;
let prismaInstance: PrismaClient | null = null;

export function getPrisma(): PrismaClient {
  if (prismaInstance) {
    return prismaInstance;
  }
  const config = getConfig();
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is not configured.');
  }

  pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
  });

  const adapter = new PrismaPg(pool);
  prismaInstance = new PrismaClient({ adapter });
  return prismaInstance;
}

export async function disconnectDatabase(): Promise<void> {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
  if (pool) {
    await pool.end();
    pool = null;
  }
}
