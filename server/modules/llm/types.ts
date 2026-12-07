export type LlmErrorCode =
  | 'INVALID_GEMINI_KEY'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_5XX'
  | 'NETWORK_ERROR'
  | 'GEMINI_MODEL_NOT_FOUND'
  | 'LLM_MALFORMED_OUTPUT';

export class LlmProviderError extends Error {
  readonly code: LlmErrorCode;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    retryable: boolean,
    status?: number,
  ) {
    super(message);
    this.name = 'LlmProviderError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

export interface LlmCallInput {
  apiKey: string;
  model: string;
  systemInstruction: string;
  userPrompt: string;
  responseJsonSchema: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LlmCallResult {
  text: string;
  totalTokens: number;
}

export interface LlmProvider {
  readonly name: string;
  generateReviewJson(input: LlmCallInput): Promise<LlmCallResult>;
}
