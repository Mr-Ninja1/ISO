"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { AuthPageShell } from "@/components/AuthPageShell";
import { useAuth } from "@/components/AuthProvider";
import { createClient } from "@/lib/auth";
import { hardNavigate } from "@/lib/client/appEntryNavigation";
import { resolvePostLoginRoute } from "@/lib/client/postLoginRouting";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";
import { useRouter } from "next/navigation";

export default function GoogleAuthCallbackPage() {
  const router = useRouter();
  const { loading } = useAuth();
  const supabase = useMemo(() => createClient(), []);
  const [error, setError] = useState("");
  const handledCodeRef = useRef<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get("error_description") || params.get("error");
    if (oauthError) {
      setError("Google sign-in was cancelled or could not be completed. Please try again.");
      return;
    }

    const code = params.get("code");
    if (!code) {
      setError("Google did not return an authorization code. Please start sign-in again.");
      return;
    }
    if (handledCodeRef.current === code) return;
    handledCodeRef.current = code;

    void (async () => {
      const { data, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
      if (exchangeError || !data.session?.user) {
        setError("Google returned to ISO Grid, but the account session could not be completed. Please try again.");
        return;
      }

      try {
        const route = await resolvePostLoginRoute(
          data.session.access_token,
          data.session.user.email || "",
          data.session.user.id,
        );
        if (isCapacitorNativeApp()) {
          hardNavigate(route.path);
        } else {
          router.replace(route.path);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Could not open your workspace.");
      }
    })();
  }, [router, supabase]);

  return (
    <AuthPageShell
      eyebrow="ISO Grid"
      title={error ? "Google sign-in was not completed" : "Signing you in"}
      subtitle="Finishing your secure account sign-in."
      formTitle="Google sign-in"
      formSubtitle="Returning to ISO Grid"
      footerText="Having trouble?"
      footerHref="/login"
      footerLabel="Back to sign in"
    >
      {error ? (
        <div className="space-y-4">
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>
          <Link href="/login" className="ws-btn-primary inline-flex h-11 w-full items-center justify-center px-4 text-sm">
            Back to sign in
          </Link>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-[var(--accent-soft)]" role="status" aria-live="polite">
          <Loader2 className="h-8 w-8 animate-spin text-[var(--hse-teal)]" aria-hidden="true" />
          <p>{loading ? "Checking your Google account…" : "Opening your workspace…"}</p>
        </div>
      )}
    </AuthPageShell>
  );
}
