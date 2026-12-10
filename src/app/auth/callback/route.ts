import { NextResponse, type NextRequest } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getPublicSiteUrl, isSupabaseConfigured } from '@/lib/supabase/config';

export async function GET(request: NextRequest) {
  const siteUrl = getPublicSiteUrl();
  if (!siteUrl || !isSupabaseConfigured()) {
    return NextResponse.redirect(new URL('/login?status=setup', request.url));
  }

  const code = request.nextUrl.searchParams.get('code');
  if (!code) return NextResponse.redirect(new URL('/login?status=unavailable', siteUrl));

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    console.warn(
      JSON.stringify({
        event: 'auth_callback_failed',
        errorType: error.name,
      }),
    );
    return NextResponse.redirect(new URL('/login?status=unavailable', siteUrl));
  }

  return NextResponse.redirect(new URL('/', siteUrl));
}
