import type { ContextPackage } from '../context-engine/types.ts';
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
    requestCount++;
    const initialResult = await input.provider.generateReviewJson({
      apiKey: input.apiKey,
      model: input.model,
      systemInstruction: REVIEW_SYSTEM_INSTRUCTION,
      userPrompt: batch.userPrompt,
      responseJsonSchema: LLM_RESPONSE_JSON_SCHEMA,
    });
    totalTokens += initialResult.totalTokens;

    const firstCheck = parseAndValidateJson(initialResult.text);
    if (firstCheck.ok) {
      rawFindings.push(...firstCheck.findings);
      continue;
    }

    // One repair attempt before failing
    repairCount++;
    requestCount++;
    const repairResult = await input.provider.generateReviewJson({
      apiKey: input.apiKey,
      model: input.model,
      systemInstruction: REVIEW_SYSTEM_INSTRUCTION,
      userPrompt: buildRepairUserPrompt(
        batch.userPrompt,
        initialResult.text,
        firstCheck.error,
      ),
      responseJsonSchema: LLM_RESPONSE_JSON_SCHEMA,
    });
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
