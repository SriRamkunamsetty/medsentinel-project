import { z } from 'zod';
import {
  apiError,
  enforceDistributedRateLimit,
  InvalidJsonError,
  isJsonContentType,
  json,
  PayloadTooLargeError,
  readJson,
  verifySameOrigin,
} from '@/lib/http';
import { decideOrgProposal } from '@/lib/proposals-service';
import { createDistributedRateLimiter } from '@/lib/rate-limit';
import { proposalDecisionSchema } from '@/lib/schemas';
import { requireOrgContext, toTenantErrorResponse } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

const limiter = createDistributedRateLimiter({
  prefix: 'proposal-decision',
  limit: 20,
  windowMs: 60_000,
});
const MAX_BODY_BYTES = 4_000;
const uuidSchema = z.uuid();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const originError = verifySameOrigin(request);
  if (originError) return originError;

  const limited = await enforceDistributedRateLimit(limiter, request);
  if ('response' in limited) return limited.response;

  if (!isJsonContentType(request)) {
    return apiError(415, 'unsupported_media_type', 'Send the request as application/json.');
  }

  const { id } = await context.params;
  const parsedId = uuidSchema.safeParse(id);
  if (!parsedId.success) {
    return apiError(422, 'invalid_request', 'Invalid proposal identifier.');
  }

  let body: unknown;
  try {
    body = await readJson(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return apiError(413, 'payload_too_large', 'Request body is too large.');
    }
    if (error instanceof InvalidJsonError) {
      return apiError(400, 'invalid_json', 'Request body is not valid JSON.');
    }
    throw error;
  }

  const parsedBody = proposalDecisionSchema.safeParse(body);
  if (!parsedBody.success) {
    return apiError(
      422,
      'invalid_request',
      'The decision payload failed validation.',
      parsedBody.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }

  try {
    const ctx = await requireOrgContext({
      requestedOrgId: parsedBody.data.orgId,
      allowedRoles: ['pharmacist', 'admin'],
    });
    const result = await decideOrgProposal(ctx, {
      proposalId: parsedId.data,
      decision: parsedBody.data.decision,
      reason: parsedBody.data.reason,
      idempotencyKey: parsedBody.data.idempotencyKey,
      expectedVersion: parsedBody.data.expectedVersion,
    });
    return json({ result, executionEnabled: false }, { cache: 'private, no-store' });
  } catch (error) {
    return toTenantErrorResponse(error);
  }
}
