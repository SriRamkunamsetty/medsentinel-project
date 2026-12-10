import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { signOut } from '@/app/login/actions';
import { MfaForm } from '@/components/MfaForm';
import { getAuthenticatedUser } from '@/lib/auth';
import { getPublicSiteUrl, isSupabaseConfigured } from '@/lib/supabase/config';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const metadata: Metadata = {
  title: 'Multi-factor authentication — MedSentinel',
};

export const dynamic = 'force-dynamic';

export default async function MfaPage() {
  if (!isSupabaseConfigured() || !getPublicSiteUrl()) {
    redirect('/login?status=setup');
  }

  const user = await getAuthenticatedUser();
  if (!user) redirect('/login');

  const supabase = await createSupabaseServerClient();
  const factors = await supabase.auth.mfa.listFactors();
  const verifiedFactor = factors.data?.totp?.find((f) => f.status === 'verified');

  const mode = user.mfaStatus === 'verified' ? 'verified' : verifiedFactor ? 'verify' : 'enroll';

  return (
    <main id="main" className="login-page" tabIndex={-1}>
      <section className="panel" aria-labelledby="mfa-heading">
        <h1 id="mfa-heading">Verify your identity</h1>
        <MfaForm mode={mode} verifiedFactorId={verifiedFactor?.id} />
        <form action={signOut}>
          <button className="btn btn--secondary" type="submit">
            Sign out
          </button>
        </form>
      </section>
    </main>
  );
}
