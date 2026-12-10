import { apiError, enforceDistributedRateLimit, json } from '@/lib/http';
import { listOrgAuditEvents } from '@/lib/proposals-service';
import { createDistributedRateLimiter } from '@/lib/rate-limit';
import { orgScopedQuerySchema } from '@/lib/schemas';
import { requireOrgContext, toTenantErrorResponse } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

const limiter = createDistributedRateLimiter({
  prefix: 'audit-get',
  limit: 30,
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
    const ctx = await requireOrgContext({
      requestedOrgId: parsed.data.orgId,
      allowedRoles: ['pharmacist', 'admin'],
    });
    const events = await listOrgAuditEvents(ctx);
    return json(
      {
        organizationId: ctx.membership.orgId,
        events,
      },
      { cache: 'private, no-store' },
    );
  } catch (error) {
    return toTenantErrorResponse(error);
  }
}
