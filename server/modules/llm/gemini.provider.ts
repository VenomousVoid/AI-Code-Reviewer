import { GoogleGenAI } from '@google/genai';
import { LlmProviderError, type LlmCallInput, type LlmCallResult, type LlmProvider } from './types.ts';

export const DEFAULT_LLM_TIMEOUT_MS = 90_000;

export function mapGeminiSdkError(err: unknown): LlmProviderError {
  if (err instanceof LlmProviderError) {
    return err;
  }

  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : undefined;
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : undefined;
  const message = err instanceof Error ? err.message : String(err);

  if (
    status === 400 ||
    status === 401 ||
    /API_KEY_INVALID|API key not valid|unauthenticated/i.test(message)
  ) {
    return new LlmProviderError(
      'INVALID_GEMINI_KEY',
      'The review owner Gemini API key was rejected by Google.',
      false,
      status ?? 401,
    );
  }

  if (status === 403 || /PERMISSION_DENIED/i.test(message)) {
    return new LlmProviderError(
      'PERMISSION_DENIED',
      'The review owner Gemini API key lacks permission for the configured model.',
      false,
      403,
    );
  }

  if (status === 404 || /NOT_FOUND/i.test(message)) {
    return new LlmProviderError(
      'GEMINI_MODEL_NOT_FOUND',
      'The configured Gemini model could not be found.',
      false,
      404,
    );
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(message)) {
    return new LlmProviderError(
      'RATE_LIMITED',
      'Gemini API rate limit reached; retrying automatically.',
      true,
      429,
    );
  }

  if (status !== undefined && status >= 500) {
    return new LlmProviderError(
      'UPSTREAM_5XX',
      'Gemini returned a temporary server error.',
      true,
      status,
    );
  }

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    /abort|timeout|fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND/i.test(message) ||
    (code !== undefined &&
      ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(code))
  ) {
    return new LlmProviderError(
      'NETWORK_ERROR',
      'Temporary network or timeout failure while calling Gemini.',
      true,
    );
  }

  return new LlmProviderError(
    'UPSTREAM_5XX',
    'Gemini request failed unexpectedly.',
    true,
    status,
  );
}

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';

  async generateReviewJson(input: LlmCallInput): Promise<LlmCallResult> {
    const ai = new GoogleGenAI({
      apiKey: input.apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(input.signal?.reason);
    if (input.signal?.aborted) {
      abortFromCaller();
    } else {
      input.signal?.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timeoutMs = input.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const response = await ai.models.generateContent({
        model: input.model,
        contents: input.userPrompt,
        config: {
          systemInstruction: input.systemInstruction,
          responseMimeType: 'application/json',
          responseJsonSchema: input.responseJsonSchema,
          abortSignal: controller.signal,
        },
      });

      const text = (response.text ?? '').trim();
      const usage = response.usageMetadata;
      const totalTokens =
        usage?.totalTokenCount ??
        (usage?.promptTokenCount ?? 0) + (usage?.candidatesTokenCount ?? 0);

      return {
        text,
        totalTokens: Math.max(0, totalTokens),
      };
    } catch (err) {
      throw mapGeminiSdkError(err);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', abortFromCaller);
    }
  }
}
