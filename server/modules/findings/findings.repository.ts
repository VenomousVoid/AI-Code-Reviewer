import { Prisma } from '../../generated/prisma/client.ts';
import { getPrisma } from '../../infra/database.ts';
import type { ValidatedFinding } from './validator.ts';

export const findingsRepository = {
  async replaceForJob(
    jobId: string,
    findings: readonly ValidatedFinding[],
  ): Promise<void> {
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.finding.deleteMany({
        where: { jobId },
      });

      if (findings.length > 0) {
        await tx.finding.createMany({
          data: findings.map((f) => ({
            jobId,
            fingerprint: f.fingerprint,
            category: f.category,
            severity: f.severity,
            confidence: f.confidence,
            title: f.title,
            explanation: f.explanation,
            impact: f.impact,
            suggestion: f.suggestion,
            path: f.path,
            startLine: f.startLine,
            endLine: f.endLine,
            evidence: f.evidence as unknown as Prisma.InputJsonValue,
          })),
        });
      }
    });
  },
};
