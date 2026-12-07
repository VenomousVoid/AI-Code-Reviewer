import type { ContextPackage } from '../context-engine/types.ts';
import { logger } from '../../infra/logger.ts';
import type { PullRequestMetadata } from '../github/github.app.ts';
import {
  REVIEW_SYSTEM_INSTRUCTION,
  buildRepairUserPrompt,
  buildReviewBatches,
} from './prompt.ts';
import {
  LLM_RESPONSE_JSON_SCHEMA,
  RawLlmResponseSchema,
  type RawLlmFinding,
} from './schemas.ts';
import { LlmProviderError, type LlmProvider } from './types.ts';

export interface RunLlmReviewInput {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  pr: Pick<PullRequestMetadata, 'title' | 'headSha' | 'baseSha'>;
  contextPackage: ContextPackage;
  now?: () => number;
  signal?: AbortSignal;
}

export interface RunLlmReviewResult {
  rawFindings: RawLlmFinding[];
  totalTokens: number;
  requestCount: number;
  repairCount: number;
  latencyMs: number;
}

function parseAndValidateJson(rawText: string):
  | { ok: true; findings: RawLlmFinding[] }
  | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'Model returned an empty response.' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
    };
  }

  const zodResult = RawLlmResponseSchema.safeParse(parsedJson);
  if (!zodResult.success) {
    return {
      ok: false,
      error: `Schema validation failed: ${zodResult.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
        .join('; ')}`,
    };
  }

  return { ok: true, findings: zodResult.data.findings };
}

export async function runLlmReview(
  input: RunLlmReviewInput,
): Promise<RunLlmReviewResult> {
  const clock = input.now ?? (() => Date.now());
  const startedAt = clock();
  const batches = buildReviewBatches(input.pr, input.contextPackage);

  const rawFindings: RawLlmFinding[] = [];
  let totalTokens = 0;
  let requestCount = 0;
  let repairCount = 0;

  for (const batch of batches) {
    input.signal?.throwIfAborted();
    requestCount++;
    const requestContext = {
      model: input.model,
      batch: requestCount,
      batchCount: batches.length,
      requestKind: 'review',
    };
    logger.info(requestContext, 'Gemini request started');
    let initialResult;
    try {
      initialResult = await input.provider.generateReviewJson({
        apiKey: input.apiKey,
        model: input.model,
        systemInstruction: REVIEW_SYSTEM_INSTRUCTION,
        userPrompt: batch.userPrompt,
        responseJsonSchema: LLM_RESPONSE_JSON_SCHEMA,
        signal: input.signal,
      });
    } catch (err) {
      logger.error(
        {
          ...requestContext,
          errorCode: err instanceof LlmProviderError ? err.code : 'UNKNOWN',
        },
        'Gemini request failed',
      );
      throw err;
    }
    logger.info(requestContext, 'Gemini request completed');
    input.signal?.throwIfAborted();
    totalTokens += initialResult.totalTokens;

    const firstCheck = parseAndValidateJson(initialResult.text);
    if (firstCheck.ok) {
      rawFindings.push(...firstCheck.findings);
      continue;
    }

    // One repair attempt before failing
    repairCount++;
    requestCount++;
    input.signal?.throwIfAborted();
    const repairContext = {
      model: input.model,
      batch: requestCount,
      batchCount: batches.length,
      requestKind: 'repair',
    };
    logger.info(repairContext, 'Gemini request started');
    let repairResult;
    try {
      repairResult = await input.provider.generateReviewJson({
        apiKey: input.apiKey,
        model: input.model,
        systemInstruction: REVIEW_SYSTEM_INSTRUCTION,
        userPrompt: buildRepairUserPrompt(
          batch.userPrompt,
          initialResult.text,
          firstCheck.error,
        ),
        responseJsonSchema: LLM_RESPONSE_JSON_SCHEMA,
        signal: input.signal,
      });
    } catch (err) {
      logger.error(
        {
          ...repairContext,
          errorCode: err instanceof LlmProviderError ? err.code : 'UNKNOWN',
        },
        'Gemini request failed',
      );
      throw err;
    }
    logger.info(repairContext, 'Gemini request completed');
    input.signal?.throwIfAborted();
    totalTokens += repairResult.totalTokens;

    const repairCheck = parseAndValidateJson(repairResult.text);
    if (!repairCheck.ok) {
      throw new LlmProviderError(
        'LLM_MALFORMED_OUTPUT',
        'The AI model returned malformed review output that could not be repaired.',
        false,
      );
    }

    rawFindings.push(...repairCheck.findings);
  }

  return {
    rawFindings,
    totalTokens,
    requestCount,
    repairCount,
    latencyMs: Math.max(0, clock() - startedAt),
  };
}
