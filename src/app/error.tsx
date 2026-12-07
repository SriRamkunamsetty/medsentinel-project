'use client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="main" tabIndex={-1}>
      <h1>Something went wrong</h1>
      <p role="alert">The dashboard could not be loaded. No data was changed.</p>
      <button className="btn" type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
