import pino from 'pino';
import { getConfig } from '../config.ts';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-signature-256"]',
  'res.headers["set-cookie"]',
  'err.config.headers.authorization',
  'err.config.headers.Authorization',
  'err.config.headers["x-goog-api-key"]',
  'err.request.headers.authorization',
  'err.request.headers.Authorization',
  'err.request.headers["x-goog-api-key"]',
  'err.response.headers["set-cookie"]',
  '*.apiKey',
  '*.*.apiKey',
  '*.geminiKey',
  '*.*.geminiKey',
  '*.token',
  '*.*.token',
  '*.accessToken',
  '*.*.accessToken',
  '*.githubToken',
  '*.*.githubToken',
  '*.secret',
  '*.*.secret',
  '*.clientSecret',
  '*.*.clientSecret',
  '*.privateKey',
  '*.*.privateKey',
  '*.privateKeyBase64',
  '*.webhookSecret',
  '*.encryptionKey',
  '*.ciphertext',
  '*.prompt',
  '*.*.prompt',
  '*.userPrompt',
  '*.systemInstruction',
  '*.sourceCode',
  '*.sourceFiles',
  '*.modelOutput',
  '*.rawBody',
  '*.patch',
  '*.snippets',
  '*.code',
];

function sanitizeErrorForLog(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) {
    return { message: typeof err === 'string' ? err : 'Non-Error exception' };
  }

  const out: Record<string, unknown> = {
    type: err.name,
    message: err.message,
  };

  if ('code' in err && typeof (err as { code?: unknown }).code === 'string') {
    out.code = (err as { code: string }).code;
  }
  if ('statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number') {
    out.statusCode = (err as { statusCode: number }).statusCode;
  }
  if ('status' in err && typeof (err as { status?: unknown }).status === 'number') {
    out.status = (err as { status: number }).status;
  }

  return out;
}

export function createLogger() {
  const config = getConfig();
  const level = config.nodeEnv === 'test' ? 'silent' : config.logLevel;

  const usePretty = config.nodeEnv === 'development';

  return pino({
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      err: sanitizeErrorForLog,
    },
    ...(usePretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              ignore: 'pid,hostname',
              translateTime: 'HH:MM:ss',
            },
          },
        }
      : {}),
  });
}

export const logger = createLogger();
