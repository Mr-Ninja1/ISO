"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { googleAuthCallbackRedirectUrl } from "@/lib/authRedirectUrls";
import { hardNavigate } from "@/lib/client/appEntryNavigation";
import { resolvePostLoginRoute } from "@/lib/client/postLoginRouting";

export function GoogleSignInOption({ disabled = false }: { disabled?: boolean }) {
  const { signInWithGoogle } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function handleGoogleSignIn() {
    setError("");
    setLoading(true);
    try {
      const result = await signInWithGoogle(googleAuthCallbackRedirectUrl());
      if (result) {
        const destination = await resolvePostLoginRoute(
          result.session.access_token,
          result.user.email,
          result.user.id
        );
        hardNavigate(destination.path);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Google sign-in could not be started.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="relative py-1" aria-hidden="true">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-[color-mix(in_srgb,var(--hse-teal)_15%,transparent)]" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-white px-3 text-xs text-slate-500">or continue with</span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => void handleGoogleSignIn()}
        disabled={disabled || loading}
        className="inline-flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
            <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z" />
            <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.3A20 20 0 0 0 24 44Z" />
            <path fill="#FBBC05" d="M12.6 27.6a12 12 0 0 1 0-7.2v-5.3H5.8a20 20 0 0 0 0 17.8l6.8-5.3Z" />
            <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 6 29.5 4 24 4A20 20 0 0 0 5.8 15.1l6.8 5.3C14.2 15.6 18.7 12 24 12Z" />
          </svg>
        )}
        {loading ? "Connecting to Google…" : "Continue with Google"}
      </button>

      {error ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
    </div>
  );
}
