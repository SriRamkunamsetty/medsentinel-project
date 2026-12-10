import type { Metadata } from 'next';
import { sendSignInLink } from './actions';

export const metadata: Metadata = {
  title: 'Sign in — MedSentinel',
};

const STATUS_MESSAGES: Record<string, string> = {
  invalid: 'Enter a valid email address.',
  sent: 'If your account is authorized, a sign-in link has been sent.',
  setup: 'Authentication is not configured. Contact the project administrator.',
  unavailable: 'Sign-in could not be completed. Contact the project administrator.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const message = status ? STATUS_MESSAGES[status] : undefined;

  return (
    <main id="main" className="login-page">
      <section className="panel" aria-labelledby="login-heading">
        <h1 id="login-heading">Sign in to MedSentinel</h1>
        <p>Access is invitation-only. Ask your organization administrator for an account.</p>
        {message && (
          <p role="status" className="notice">
            {message}
          </p>
        )}
        <form action={sendSignInLink}>
          <label htmlFor="email">Work email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
          <button className="btn" type="submit">
            Email me a sign-in link
          </button>
        </form>
      </section>
    </main>
  );
}
