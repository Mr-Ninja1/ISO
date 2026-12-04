"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthPageShell } from "@/components/AuthPageShell";

export default function GoogleAuthFailedPage() {
  const searchParams = useSearchParams();
  const reason = searchParams.get("reason");
  const message = reason === "provider_error"
    ? "Google sign-in was cancelled or Google could not complete the request. Please try again."
    : "Google returned to ISO Grid, but the account session could not be completed. Please try again.";

  return (
    <AuthPageShell
      eyebrow="ISO Grid"
      title="Google sign-in was not completed"
      subtitle="We could not finish connecting your Google account."
      formTitle="Google sign-in"
      formSubtitle="Returning to ISO Grid"
      footerText="Having trouble?"
      footerHref="/login"
      footerLabel="Back to sign in"
    >
      <div className="space-y-4">
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p>
        <Link href="/login" className="ws-btn-primary inline-flex h-11 w-full items-center justify-center px-4 text-sm">
          Back to sign in
        </Link>
      </div>
    </AuthPageShell>
  );
}
