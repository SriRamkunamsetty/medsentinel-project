import { redirect } from 'next/navigation';
import { Dashboard } from '@/components/Dashboard';
import { analyseScenario } from '@/lib/analysis-service';
import { getAuthenticatedUser, isAuthenticationRequired, isMfaEnforced } from '@/lib/auth';
import { DEFAULT_QUERY, parseQuery } from '@/lib/schemas';
import { getPublicSiteUrl, isSupabaseConfigured } from '@/lib/supabase/config';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const dynamic = 'force-dynamic';

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const authenticated = isAuthenticationRequired();
  if (authenticated) {
    if (!isSupabaseConfigured() || !getPublicSiteUrl()) {
      redirect('/login?status=setup');
    }
    const user = await getAuthenticatedUser();
    if (!user) redirect('/login');
    if (isMfaEnforced() && user.mfaStatus !== 'verified') redirect('/auth/mfa');
  }

  const parsed = parseQuery(await searchParams);
  const query = parsed.success ? parsed.data : DEFAULT_QUERY;
  const { dataset, analysis } = analyseScenario(query);
  return (
    <Dashboard
      dataset={dataset}
      analysis={analysis}
      query={query}
      usedDefaults={!parsed.success}
      authenticated={authenticated}
    />
  );
}
