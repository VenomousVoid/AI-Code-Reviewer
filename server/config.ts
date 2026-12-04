import 'dotenv/config';
import { z } from 'zod';

const OptionalNonEmptyString = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  z.string().min(1).optional(),
);

const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  APP_URL: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().url().optional(),
  ),
  DATABASE_URL: OptionalNonEmptyString,
  DIRECT_URL: OptionalNonEmptyString,
  GITHUB_APP_ID: OptionalNonEmptyString,
  GITHUB_APP_SLUG: OptionalNonEmptyString,
  GITHUB_APP_CLIENT_ID: OptionalNonEmptyString,
  GITHUB_APP_CLIENT_SECRET: OptionalNonEmptyString,
  GITHUB_APP_PRIVATE_KEY_BASE64: OptionalNonEmptyString,
  GITHUB_WEBHOOK_SECRET: OptionalNonEmptyString,
  ENCRYPTION_KEY: OptionalNonEmptyString,
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.8-flash'),
  RUN_WORKER_IN_PROCESS: z
    .preprocess((val) => {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') return val.toLowerCase() !== 'false';
      return true;
    }, z.boolean())
    .default(true),
});

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  appUrl: string | null;
  databaseUrl: string | null;
  directUrl: string | null;
  githubAppId: string | null;
  githubAppSlug: string | null;
  githubAppClientId: string | null;
  githubAppClientSecret: string | null;
  githubAppPrivateKeyBase64: string | null;
  githubWebhookSecret: string | null;
  encryptionKey: string | null;
  geminiModel: string;
  runWorkerInProcess: boolean;
  configured: boolean;
  missingVars: string[];
}

function isValidEncryptionKey(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return Buffer.from(value, 'base64').length === 32;
  } catch {
    return false;
  }
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = BaseEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
  }

  const env = parsed.data;
  const missingVars: string[] = [];

  if (!env.APP_URL) missingVars.push('APP_URL');
  if (!env.DATABASE_URL) missingVars.push('DATABASE_URL');
  if (!env.DIRECT_URL) missingVars.push('DIRECT_URL');
  if (!env.GITHUB_APP_ID) missingVars.push('GITHUB_APP_ID');
  if (!env.GITHUB_APP_SLUG) missingVars.push('GITHUB_APP_SLUG');
  if (!env.GITHUB_APP_CLIENT_ID) missingVars.push('GITHUB_APP_CLIENT_ID');
  if (!env.GITHUB_APP_CLIENT_SECRET) missingVars.push('GITHUB_APP_CLIENT_SECRET');
  if (!env.GITHUB_APP_PRIVATE_KEY_BASE64) missingVars.push('GITHUB_APP_PRIVATE_KEY_BASE64');
  if (!env.GITHUB_WEBHOOK_SECRET) missingVars.push('GITHUB_WEBHOOK_SECRET');
  if (!isValidEncryptionKey(env.ENCRYPTION_KEY)) {
    missingVars.push('ENCRYPTION_KEY');
  }

  const configured = missingVars.length === 0;

  if (env.NODE_ENV === 'production' && !configured) {
    throw new Error(
      `Missing or invalid required environment variables in production: ${missingVars.join(', ')}`,
    );
  }

  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    appUrl: env.APP_URL ?? null,
    databaseUrl: env.DATABASE_URL ?? null,
    directUrl: env.DIRECT_URL ?? null,
    githubAppId: env.GITHUB_APP_ID ?? null,
    githubAppSlug: env.GITHUB_APP_SLUG ?? null,
    githubAppClientId: env.GITHUB_APP_CLIENT_ID ?? null,
    githubAppClientSecret: env.GITHUB_APP_CLIENT_SECRET ?? null,
    githubAppPrivateKeyBase64: env.GITHUB_APP_PRIVATE_KEY_BASE64 ?? null,
    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET ?? null,
    encryptionKey: env.ENCRYPTION_KEY ?? null,
    geminiModel: env.GEMINI_MODEL,
    runWorkerInProcess: env.RUN_WORKER_IN_PROCESS,
    configured,
    missingVars,
  };
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }
  return cachedConfig;
}

export function resetConfigForTests(): void {
  cachedConfig = null;
}
