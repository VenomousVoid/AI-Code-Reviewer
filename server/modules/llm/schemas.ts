import { ConfidenceSchema, SeveritySchema } from '@shared/schemas.ts';
import { z } from 'zod';

export const RawLlmEvidenceSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  reason: z.string().min(1),
});

export const RawLlmFindingSchema = z.object({
  category: z.string().min(1),
  severity: SeveritySchema,
  confidence: ConfidenceSchema,
  title: z.string().min(1),
  explanation: z.string().min(1),
  impact: z.string().min(1),
  suggestion: z.string().min(1),
  path: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  evidence: z.array(RawLlmEvidenceSchema).min(1),
});

export const RawLlmResponseSchema = z.object({
  findings: z.array(RawLlmFindingSchema),
});

export type RawLlmEvidence = z.infer<typeof RawLlmEvidenceSchema>;
export type RawLlmFinding = z.infer<typeof RawLlmFindingSchema>;
export type RawLlmResponse = z.infer<typeof RawLlmResponseSchema>;

export const LLM_RESPONSE_JSON_SCHEMA = z.toJSONSchema(RawLlmResponseSchema) as Record<
  string,
  unknown
>;
