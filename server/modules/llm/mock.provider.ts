import type { LlmCallInput, LlmCallResult, LlmProvider } from './types.ts';

export type MockLlmHandler = (
  input: LlmCallInput,
  callIndex: number,
) => LlmCallResult | Promise<LlmCallResult>;

export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly calls: LlmCallInput[] = [];
  private readonly handler: MockLlmHandler;

  constructor(handler: MockLlmHandler) {
    this.handler = handler;
  }

  static fromSequence(
    steps: Array<
      | LlmCallResult
      | Error
      | ((input: LlmCallInput, callIndex: number) => LlmCallResult | Promise<LlmCallResult>)
    >,
  ): MockProvider {
    return new MockProvider(async (input, callIndex) => {
      const step = steps[Math.min(callIndex, steps.length - 1)];
      if (step instanceof Error) {
        throw step;
      }
      if (typeof step === 'function') {
        return step(input, callIndex);
      }
      return step;
    });
  }

  async generateReviewJson(input: LlmCallInput): Promise<LlmCallResult> {
    const callIndex = this.calls.length;
    this.calls.push(input);
    return this.handler(input, callIndex);
  }
}
