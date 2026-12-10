import { analyseScenario } from '@/lib/analysis-service';
import { requireAuthenticatedRequest } from '@/lib/auth';
import { narrateWithGemini } from '@/lib/gemini';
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
import { ruleBasedNarrative } from '@/lib/narrative';
import { createDistributedRateLimiter } from '@/lib/rate-limit';
import { explainRequestSchema } from '@/lib/schemas';

export const dynamic = 'force-dynamic';

const limiter = createDistributedRateLimiter({
  prefix: 'explain-post',
  limit: 20,
  windowMs: 60_000,
});
const MAX_BODY_BYTES = 2_000;

/**
 * POST /api/explain with `{ facilityId, medicineId, scenario?, horizon?, demand? }`.
 *
 * The client only sends identifiers. Facts are recomputed on the server, so a caller cannot
 * inject text into the model prompt. Gemini is optional: without GEMINI_API_KEY, or on any
 * error, the response uses the rule-based narrative and says so in `source`.
 */
export async function POST(request: Request) {
  const originError = verifySameOrigin(request);
  if (originError) return originError;

  const authResponse = await requireAuthenticatedRequest();
  if (authResponse) return authResponse;

  const limited = await enforceDistributedRateLimit(limiter, request);
  if ('response' in limited) return limited.response;
  if (!isJsonContentType(request)) {
    return apiError(415, 'unsupported_media_type', 'Send the request as application/json.');
  }

  let body: unknown;
  try {
    body = await readJson(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError)
      return apiError(413, 'payload_too_large', 'Request body is too large.');
    if (error instanceof InvalidJsonError)
      return apiError(400, 'invalid_json', 'Request body is not valid JSON.');
    throw error;
  }

  const parsed = explainRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(422, 'invalid_request', 'The request failed validation.');
  }
  const { facilityId, medicineId, scenario, horizon, demand } = parsed.data;

  const { analysis } = analyseScenario({ scenario, horizon, demand });
  const explanation = analysis.explanations.find(
    (e) => e.facilityId === facilityId && e.medicineId === medicineId,
  );
  if (!explanation) {
    return apiError(404, 'not_found', 'No explanation exists for that facility and medicine.');
  }

  const fallback = ruleBasedNarrative(explanation);
  const apiKey = process.env.NODE_ENV === 'production' ? '' : (process.env.GEMINI_API_KEY ?? '');
  const generated = apiKey
    ? await narrateWithGemini(explanation, {
        apiKey,
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
      })
    : null;

  return json({
    explanation,
    narrative: generated ?? fallback,
    source: generated ? 'gemini' : 'rules',
  });
}
