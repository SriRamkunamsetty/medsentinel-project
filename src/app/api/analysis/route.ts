import { analyze, ConfigError } from '@/engine/analyze';
import { DatasetIndexError } from '@/engine/context';
import { analyseScenario } from '@/lib/analysis-service';
import { isAuthenticationRequired, requireAuthenticatedRequest } from '@/lib/auth';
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
import { createDistributedRateLimiter } from '@/lib/rate-limit';
import { analysisRequestSchema, LIMITS, parseQuery } from '@/lib/schemas';
import { isRealDataEnabled } from '@/lib/supabase/config';
import { requireOrgContext, toTenantErrorResponse } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

const getLimiter = createDistributedRateLimiter({
  prefix: 'analysis-get',
  limit: 60,
  windowMs: 60_000,
});
const postLimiter = createDistributedRateLimiter({
  prefix: 'analysis-post',
  limit: 10,
  windowMs: 60_000,
});

/** GET /api/analysis?scenario=example|network&horizon=7|14|21|30&demand=50..300 */
export async function GET(request: Request) {
  const authResponse = await requireAuthenticatedRequest();
  if (authResponse) return authResponse;

  const limited = await enforceDistributedRateLimit(getLimiter, request);
  if ('response' in limited) return limited.response;

  const raw = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = parseQuery(raw);
  if (!parsed.success) {
    return apiError(
      400,
      'invalid_query',
      'One or more query parameters are invalid.',
      parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    );
  }

  const { dataset, analysis } = analyseScenario(parsed.data);
  return json(
    {
      scenario: parsed.data.scenario,
      facilities: dataset.facilities.map((f) => ({ id: f.id, name: f.name })),
      medicines: dataset.medicines.map((m) => ({ id: m.id, name: m.name })),
      analysis,
    },
    {
      cache: isAuthenticationRequired()
        ? 'private, no-store'
        : 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
    },
  );
}

/** POST /api/analysis with `{ dataset, config? }` to analyse your own inventory records. */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === 'production' && !isRealDataEnabled()) {
    return apiError(
      503,
      'production_auth_required',
      'Custom dataset analysis is disabled until authenticated, tenant-scoped access and clinical validation are enabled.',
    );
  }

  const originError = verifySameOrigin(request);
  if (originError) return originError;

  if (process.env.NODE_ENV === 'production') {
    try {
      await requireOrgContext({ allowedRoles: ['pharmacist', 'admin'] });
    } catch (error) {
      return toTenantErrorResponse(error);
    }
  } else {
    const authResponse = await requireAuthenticatedRequest();
    if (authResponse) return authResponse;
  }

  const limited = await enforceDistributedRateLimit(postLimiter, request);
  if ('response' in limited) return limited.response;
  if (!isJsonContentType(request)) {
    return apiError(415, 'unsupported_media_type', 'Send the request as application/json.');
  }

  let body: unknown;
  try {
    body = await readJson(request, LIMITS.bodyBytes);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return apiError(
        413,
        'payload_too_large',
        `Request body is limited to ${LIMITS.bodyBytes} bytes.`,
      );
    }
    if (error instanceof InvalidJsonError)
      return apiError(400, 'invalid_json', 'Request body is not valid JSON.');
    throw error;
  }

  const parsed = analysisRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      422,
      'invalid_dataset',
      'The dataset failed validation.',
      parsed.error.issues.slice(0, 20).map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    );
  }

  try {
    return json({ analysis: analyze(parsed.data.dataset, parsed.data.config ?? {}) });
  } catch (error) {
    if (
      error instanceof ConfigError ||
      error instanceof DatasetIndexError ||
      error instanceof RangeError
    ) {
      return apiError(422, 'invalid_dataset', error.message);
    }
    const requestId = crypto.randomUUID();
    console.error(
      JSON.stringify({
        event: 'custom_analysis_failed',
        requestId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      }),
    );
    return apiError(500, 'internal_error', 'Analysis failed unexpectedly.', undefined, {
      'X-Request-ID': requestId,
    });
  }
}
