import { verify } from '@octokit/webhooks-methods';
import { z } from 'zod';
import { getConfig } from '../../config.ts';
import { AppError } from '../../infra/errors.ts';
import { logger } from '../../infra/logger.ts';
import { webhookRepository } from './webhook.repository.ts';

const ACTIVE_PR_ACTIONS = new Set([
  'opened',
  'synchronize',
  'reopened',
  'ready_for_review',
]);

const PullRequestWebhookSchema = z.object({
  action: z.string(),
  number: z.number().int().positive(),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    html_url: z.string().url(),
    draft: z.boolean().optional().default(false),
    head: z.object({ sha: z.string().min(1) }),
    base: z.object({ sha: z.string().min(1) }),
  }),
  repository: z.object({
    id: z.number().int().positive(),
    full_name: z.string(),
  }),
  installation: z
    .object({
      id: z.number().int().positive(),
    })
    .optional(),
});

const InstallationWebhookSchema = z.object({
  action: z.string(),
  installation: z.object({
    id: z.number().int().positive(),
  }),
});

const InstallationReposWebhookSchema = z.object({
  action: z.string(),
  installation: z.object({
    id: z.number().int().positive(),
  }),
  repositories_added: z
    .array(
      z.object({
        id: z.number().int().positive(),
        full_name: z.string(),
        private: z.boolean(),
      }),
    )
    .optional()
    .default([]),
  repositories_removed: z
    .array(
      z.object({
        id: z.number().int().positive(),
      }),
    )
    .optional()
    .default([]),
});

export interface WebhookResult {
  ok: true;
  duplicate?: boolean;
  ignored?: boolean;
  queued?: boolean;
  jobId?: string;
  reason?: string;
}

export function createWebhookService(onWakeWorker: () => void = () => {}) {
  return {
    async handleWebhook(params: {
      rawBody: Buffer;
      signature256: string | undefined;
      deliveryId: string | undefined;
      event: string | undefined;
    }): Promise<WebhookResult> {
      const config = getConfig();
      if (!config.githubWebhookSecret) {
        throw new AppError(503, 'SERVER_NOT_CONFIGURED', 'Webhook secret is not configured.');
      }

      if (!params.signature256) {
        throw new AppError(401, 'INVALID_SIGNATURE', 'Missing webhook signature.');
      }

      const rawText = params.rawBody.toString('utf8');
      const isValid = await verify(
        config.githubWebhookSecret,
        rawText,
        params.signature256,
      );
      if (!isValid) {
        throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature.');
      }

      if (!params.deliveryId || !params.event) {
        throw new AppError(
          400,
          'MISSING_WEBHOOK_HEADERS',
          'Missing X-GitHub-Delivery or X-GitHub-Event header.',
        );
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawText);
      } catch {
        throw new AppError(400, 'INVALID_PAYLOAD', 'Webhook body must be valid JSON.');
      }

      if (params.event === 'pull_request') {
        const parsed = PullRequestWebhookSchema.parse(payload);

        if (!ACTIVE_PR_ACTIONS.has(parsed.action)) {
          const rec = await webhookRepository.recordDeliveryOnly(
            params.deliveryId,
            params.event,
            parsed.action,
          );
          return rec.duplicate
            ? { ok: true, duplicate: true }
            : { ok: true, ignored: true, reason: 'action_ignored' };
        }

        if (parsed.pull_request.draft || !parsed.installation) {
          const rec = await webhookRepository.recordDeliveryOnly(
            params.deliveryId,
            params.event,
            parsed.action,
          );
          return rec.duplicate
            ? { ok: true, duplicate: true }
            : {
                ok: true,
                ignored: true,
                reason: parsed.pull_request.draft ? 'draft_pr' : 'missing_installation',
              };
        }

        const result = await webhookRepository.enqueuePullRequestJob({
          deliveryId: params.deliveryId,
          event: params.event,
          action: parsed.action,
          githubInstallationId: BigInt(parsed.installation.id),
          githubRepoId: BigInt(parsed.repository.id),
          prNumber: parsed.pull_request.number,
          prTitle: parsed.pull_request.title,
          prUrl: parsed.pull_request.html_url,
          headSha: parsed.pull_request.head.sha,
          baseSha: parsed.pull_request.base.sha,
        });

        if (result.duplicate) {
          return { ok: true, duplicate: true };
        }

        if (!result.queued) {
          return {
            ok: true,
            ignored: true,
            reason: 'reason' in result ? result.reason : 'not_queued',
          };
        }

        logger.info(
          { jobId: result.jobId, prNumber: parsed.pull_request.number },
          'Queued review job from webhook',
        );
        onWakeWorker();
        return { ok: true, queued: true, jobId: result.jobId };
      }

      if (params.event === 'installation') {
        const parsed = InstallationWebhookSchema.parse(payload);
        const res = await webhookRepository.handleInstallationEvent({
          deliveryId: params.deliveryId,
          action: parsed.action,
          githubInstallationId: BigInt(parsed.installation.id),
        });
        return res.duplicate ? { ok: true, duplicate: true } : { ok: true };
      }

      if (params.event === 'installation_repositories') {
        const parsed = InstallationReposWebhookSchema.parse(payload);
        const res = await webhookRepository.handleInstallationRepositoriesEvent({
          deliveryId: params.deliveryId,
          action: parsed.action,
          githubInstallationId: BigInt(parsed.installation.id),
          added: parsed.repositories_added.map((r) => ({
            id: BigInt(r.id),
            fullName: r.full_name,
            isPrivate: r.private,
          })),
          removedIds: parsed.repositories_removed.map((r) => BigInt(r.id)),
        });
        return res.duplicate ? { ok: true, duplicate: true } : { ok: true };
      }

      const action =
        typeof payload === 'object' &&
        payload !== null &&
        'action' in payload &&
        typeof (payload as { action?: unknown }).action === 'string'
          ? (payload as { action: string }).action
          : null;

      const rec = await webhookRepository.recordDeliveryOnly(
        params.deliveryId,
        params.event,
        action,
      );
      return rec.duplicate
        ? { ok: true, duplicate: true }
        : { ok: true, ignored: true, reason: 'event_ignored' };
    },
  };
}
