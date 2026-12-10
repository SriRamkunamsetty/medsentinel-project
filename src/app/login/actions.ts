'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getPublicSiteUrl, isSupabaseConfigured } from '@/lib/supabase/config';

const emailSchema = z.email();

export async function sendSignInLink(formData: FormData): Promise<void> {
  const parsed = emailSchema.safeParse(formData.get('email'));
  if (!parsed.success) redirect('/login?status=invalid');

  const siteUrl = getPublicSiteUrl();
  if (!isSupabaseConfigured() || !siteUrl) redirect('/login?status=setup');

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: `${siteUrl}/auth/callback`,
    },
  });

  if (error) {
    console.warn(
      JSON.stringify({
        event: 'auth_sign_in_link_failed',
        errorType: error.name,
      }),
    );
    redirect('/login?status=unavailable');
  }

  redirect('/login?status=sent');
}

export async function signOut(): Promise<void> {
  if (!isSupabaseConfigured()) redirect('/login?status=setup');
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error('Could not sign out. Please try again.');
  redirect('/login');
}
