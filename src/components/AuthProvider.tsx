"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  browserSupabaseAuthStorageKey,
  createCookieAuthClient,
  createClient,
  ISO_MOBILE_SHELL_LS_KEY,
  readCachedAuthUser,
  readPersistedSupabaseSession,
  writeBrowserSupabaseSession,
  writeCachedAuthUser,
} from "@/lib/auth";
import { apiUrl } from "@/lib/client/apiBase";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";
import { signInWithGoogleNative } from "@/lib/client/nativeGoogleSignIn";
import { setAuthHydrating } from "@/lib/client/nativeStartupGate";

type AuthContextType = {
  session: Session | null;
  user: { id: string; email: string } | null;
  loading: boolean;
  signUp: (
    email: string,
    password: string,
    options?: { emailRedirectTo?: string }
  ) => Promise<{ userId: string | null }>;
  signIn: (email: string, password: string) => Promise<{ session: Session; user: { id: string; email: string } }>;
  signInDemo: () => Promise<{ session: Session; user: { id: string; email: string } }>;
  signInWithGoogle: (redirectTo: string) => Promise<{ session: Session; user: { id: string; email: string } } | null>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function hydrateSupabaseSession(
  supabase: ReturnType<typeof createClient>
): Promise<Session | null> {
  const {
    data: { session: supaSession },
  } = await supabase.auth.getSession();

  if (supaSession?.access_token) return supaSession;

  const fallback = readPersistedSupabaseSession();
  if (!fallback?.access_token || !fallback.refresh_token) {
    return fallback?.access_token ? fallback : null;
  }

  const { data, error } = await supabase.auth.setSession({
    access_token: fallback.access_token,
    refresh_token: fallback.refresh_token,
  });

  if (error) {
    writeBrowserSupabaseSession(fallback);
    return fallback;
  }

  return data.session ?? fallback;
}

const SESSION_HYDRATE_TIMEOUT_MS = isCapacitorNativeApp() ? 2000 : 4000;

async function hydrateSupabaseSessionWithTimeout(
  supabase: ReturnType<typeof createClient>
): Promise<Session | null> {
  const fallback = readPersistedSupabaseSession();
  try {
    const resolved = await Promise.race<Session | null>([
      hydrateSupabaseSession(supabase),
      new Promise((resolve) => {
        window.setTimeout(() => resolve(fallback), SESSION_HYDRATE_TIMEOUT_MS);
      }),
    ]);
    return resolved ?? fallback;
  } catch {
    return fallback;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Keep SSR and the browser's first hydration render identical. Cached auth is
  // restored in a layout effect before paint, rather than in state initializers.
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<{ id: string; email: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const activeUserIdRef = useRef<string | null>(null);
  const sessionTransitionRef = useRef(0);
  const supabase = useMemo(() => createClient(), []);

  useLayoutEffect(() => {
    const persisted = readPersistedSupabaseSession();
    const cached = readCachedAuthUser();
    if (!persisted?.access_token && !cached?.id) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore cached auth before paint after the deterministic hydration render.
    if (persisted?.access_token) setSession(persisted);
    const nextUser = persisted?.user?.id
      ? { id: persisted.user.id, email: persisted.user.email || "" }
      : cached;
    if (nextUser) {
      activeUserIdRef.current = nextUser.id;
      setUser(nextUser);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    setAuthHydrating(loading);
    return () => setAuthHydrating(false);
  }, [loading]);

  useEffect(() => {
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      setLoading(false);
    }, SESSION_HYDRATE_TIMEOUT_MS + 500);

    const applySession = (resolved: Session | null, transition: number) => {
      if (cancelled || transition !== sessionTransitionRef.current) return;
      setSession(resolved);
      if (resolved?.user?.id) {
        activeUserIdRef.current = resolved.user.id;
        const nextUser = { id: resolved.user.id, email: resolved.user.email || "" };
        setUser(nextUser);
        writeCachedAuthUser(nextUser);
      }
    };

    const getSession = async () => {
      const transition = sessionTransitionRef.current;
      try {
        const resolved = await hydrateSupabaseSessionWithTimeout(supabase);
        applySession(resolved, transition);
      } catch {
        if (cancelled) return;
        const fallback = readPersistedSupabaseSession();
        applySession(fallback, transition);
      } finally {
        if (cancelled) return;
        setLoading(false);
        window.clearTimeout(timeoutId);
        try {
          const { dispatchAuthReady } = await import("@/lib/capacitor/otaEvents");
          dispatchAuthReady();
        } catch {
          // ignore on web-only builds
        }
      }
    };

    getSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (cancelled) return;
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") sessionTransitionRef.current += 1;

      if (nextSession?.user) {
        const nextUserId = nextSession.user.id;
        if (event === "SIGNED_IN" && activeUserIdRef.current && activeUserIdRef.current !== nextUserId) {
          try {
            localStorage.removeItem("lastTenantSlug");
            localStorage.removeItem("active-staff-profile:v1");
          } catch {
            // ignore
          }
        }
        activeUserIdRef.current = nextUserId;
        setSession(nextSession);
        const nextUser = { id: nextSession.user.id, email: nextSession.user.email || "" };
        setUser(nextUser);
        writeCachedAuthUser(nextUser);
        writeBrowserSupabaseSession(nextSession);
      } else if (event === "SIGNED_OUT") {
        activeUserIdRef.current = null;
        setSession(null);
        setUser(null);
        try {
          localStorage.removeItem("lastTenantSlug");
          localStorage.removeItem("active-staff-profile:v1");
          localStorage.removeItem(ISO_MOBILE_SHELL_LS_KEY);
          localStorage.removeItem(browserSupabaseAuthStorageKey());
        } catch {
          // ignore
        }
        writeCachedAuthUser(null);
      } else {
        // INITIAL_SESSION / TOKEN_REFRESHED with null — do not wipe a session we just set via API sign-in.
        const fallback = readPersistedSupabaseSession();
        if (fallback?.access_token) {
          setSession((prev) => prev ?? fallback);
          if (fallback.user?.id) {
            setUser((prev) => prev ?? { id: fallback.user!.id, email: fallback.user!.email || "" });
          }
        }
      }

      setLoading(false);
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      subscription.unsubscribe();
    };
  }, [supabase]);

  const applySignedInSession = useCallback(
    async (sessionPayload: Session, userPayload: { id: string; email: string }) => {
      const { data, error } = await supabase.auth.setSession({
        access_token: sessionPayload.access_token,
        refresh_token: sessionPayload.refresh_token,
      });

      const activeSession = data.session ?? sessionPayload;
      if (error) {
        writeBrowserSupabaseSession(sessionPayload);
      } else if (activeSession) {
        writeBrowserSupabaseSession(activeSession);
      }

      setSession(activeSession);
      setUser(userPayload);
      activeUserIdRef.current = userPayload.id;
      writeCachedAuthUser(userPayload);

      return { session: activeSession, user: userPayload };
    },
    [supabase]
  );

  const signUp = useCallback(
    async (email: string, password: string, options?: { emailRedirectTo?: string }) => {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: options?.emailRedirectTo ? { emailRedirectTo: options.emailRedirectTo } : undefined,
      });
      if (error) throw error;
      return { userId: data.user?.id ?? null };
    },
    [supabase]
  );

  const signIn = useCallback(
    async (email: string, password: string) => {
      // Native app: sign in with Supabase directly. The hosted /api/auth/sign-in route
      // is for the web cookie flow and often returns a broken response through CapacitorHttp.
      if (isCapacitorNativeApp()) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error || !data.session || !data.user) {
          throw new Error(error?.message || "Sign in failed");
        }

        return applySignedInSession(data.session, {
          id: data.user.id,
          email: data.user.email || email,
        });
      }

      let apiUnavailable = false;

      try {
        const res = await fetch(apiUrl("/api/auth/sign-in"), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ email, password }),
        });

        if (res.status === 404 || res.status === 405) {
          apiUnavailable = true;
        } else {
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(payload?.error || "Sign in failed");
          }

          const sessionPayload = payload?.session as Session | undefined;
          const userPayload = payload?.user as { id?: string; email?: string } | undefined;
          if (!sessionPayload?.access_token || !sessionPayload.refresh_token || !userPayload?.id) {
            throw new Error("Sign in failed");
          }

          return applySignedInSession(sessionPayload, {
            id: userPayload.id,
            email: userPayload.email || email,
          });
        }
      } catch (error: unknown) {
        if (!apiUnavailable) {
          const message = error instanceof Error ? error.message : "";
          const isNetworkError =
            message.includes("fetch") || message.includes("network");
          const isBrokenApiPayload =
            message === "Sign in failed" ||
            message.startsWith("Sign in failed:");
          if (message && !isNetworkError && !isBrokenApiPayload) {
            throw error;
          }
          apiUnavailable = true;
        }
      }

      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.session || !data.user) {
        throw new Error(error?.message || "Sign in failed");
      }

      return applySignedInSession(data.session, {
        id: data.user.id,
        email: data.user.email || email,
      });
    },
    [applySignedInSession, supabase]
  );

  const signInDemo = useCallback(async () => {
    const response = await fetch(apiUrl("/api/demo/sign-in"), {
      method: "POST",
      headers: { accept: "application/json" },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || "Could not open the demo workspace.");
    }
    const sessionPayload = payload?.session as Session | undefined;
    const userPayload = payload?.user as { id?: string; email?: string } | undefined;
    if (!sessionPayload?.access_token || !sessionPayload.refresh_token || !userPayload?.id) {
      throw new Error("Could not open the demo workspace.");
    }
    return applySignedInSession(sessionPayload, {
      id: userPayload.id,
      email: userPayload.email || "",
    });
  }, [applySignedInSession]);

  const signInWithGoogle = useCallback(
    async (redirectTo: string) => {
      if (isCapacitorNativeApp()) {
        const nativeSession = await signInWithGoogleNative(supabase);
        return applySignedInSession(nativeSession, {
          id: nativeSession.user.id,
          email: nativeSession.user.email || "",
        });
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
      return null;
    },
    [applySignedInSession, supabase]
  );

  const signOut = useCallback(async () => {
    sessionTransitionRef.current += 1;
    try {
      const results = await Promise.allSettled([
        supabase.auth.signOut(),
        createCookieAuthClient().auth.signOut(),
      ]);
      const failure = results.find((result) => result.status === "rejected" || (result.status === "fulfilled" && result.value.error));
      if (failure?.status === "rejected") throw failure.reason;
      if (failure?.status === "fulfilled" && failure.value.error) throw failure.value.error;
    } finally {
      try {
        localStorage.removeItem("lastTenantSlug");
        localStorage.removeItem("active-staff-profile:v1");
        localStorage.removeItem(ISO_MOBILE_SHELL_LS_KEY);
        localStorage.removeItem(browserSupabaseAuthStorageKey());
      } catch {
        // ignore
      }
      writeCachedAuthUser(null);
      activeUserIdRef.current = null;
      setSession(null);
      setUser(null);
    }
  }, [supabase]);

  const value = useMemo(
    () => ({ session, user, loading, signUp, signIn, signInDemo, signInWithGoogle, signOut }),
    [session, user, loading, signUp, signIn, signInDemo, signInWithGoogle, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}

export function useOptionalAuth() {
  return useContext(AuthContext);
}

export { hasPersistedAuthCredentials } from "@/lib/auth";
