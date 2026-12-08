import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPrismaMock } = vi.hoisted(() => ({
  getPrismaMock: vi.fn(),
}));

vi.mock('../server/infra/database.ts', () => ({
  getPrisma: getPrismaMock,
}));

import { jobsRepository } from '../server/modules/jobs/jobs.repository.ts';

describe('stale manual publishing recovery', () => {
  beforeEach(() => vi.resetAllMocks());

  it('marks only stale terminal PENDING publishes as FAILED without requeueing them', async () => {
    const executeRaw = vi.fn()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1);
    getPrismaMock.mockReturnValue({ $executeRaw: executeRaw } as never);

    const recovered = await jobsRepository.recoverStaleJobs(
      new Date('2026-12-08T00:00:00.000Z'),
    );

    expect(recovered).toBe(3);
    expect(executeRaw).toHaveBeenCalledTimes(2);
    const terminalQuery = String.raw(
      { raw: executeRaw.mock.calls[1][0] as TemplateStringsArray },
    );
    expect(terminalQuery).toContain("'COMPLETED'::\"ReviewJobStatus\"");
    expect(terminalQuery).toContain("'PARTIALLY_COMPLETED'::\"ReviewJobStatus\"");
    expect(terminalQuery).toContain("publish_status = 'PENDING'::\"PublishStatus\"");
    expect(terminalQuery).toContain("publish_status = 'FAILED'::\"PublishStatus\"");
    expect(terminalQuery).not.toContain("status = 'QUEUED'");
  });
});
