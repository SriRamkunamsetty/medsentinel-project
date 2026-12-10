import { enforceDistributedRateLimit, json, apiError } from '@/lib/http';
import { listOrgProposals } from '@/lib/proposals-service';
import { createDistributedRateLimiter } from '@/lib/rate-limit';
import { orgScopedQuerySchema } from '@/lib/schemas';
import { requireOrgContext, toTenantErrorResponse } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

const limiter = createDistributedRateLimiter({
  prefix: 'proposals-get',
  limit: 60,
  windowMs: 60_000,
});

export async function GET(request: Request) {
  const limited = await enforceDistributedRateLimit(limiter, request);
  if ('response' in limited) return limited.response;

  const raw = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = orgScopedQuerySchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, 'invalid_query', 'Invalid organization filter.');
  }

  try {
    const ctx = await requireOrgContext({ requestedOrgId: parsed.data.orgId });
    const proposals = await listOrgProposals(ctx);
    return json(
      {
        organization: {
          id: ctx.membership.orgId,
          slug: ctx.membership.orgSlug,
          name: ctx.membership.orgName,
          role: ctx.membership.role,
        },
        proposals,
        executionEnabled: false,
      },
      { cache: 'private, no-store' },
    );
  } catch (error) {
    return toTenantErrorResponse(error);
  }
}
