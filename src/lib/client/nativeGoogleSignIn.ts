import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

const NATIVE_AUTH_REDIRECT = "com.isogrid.app://auth/callback";
const AUTH_CALLBACK_TIMEOUT_MS = 2 * 60 * 1000;

/** Complete Supabase PKCE OAuth in the system browser, then receive its deep link in the app. */
export async function signInWithGoogleNative(supabase: SupabaseClient): Promise<Session> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: NATIVE_AUTH_REDIRECT,
      skipBrowserRedirect: true,
      queryParams: { prompt: "select_account" },
    },
  });

  if (error) throw error;
  if (!data.url) throw new Error("Google sign-in could not be opened.");

  return new Promise<Session>((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let cancelTimerId: ReturnType<typeof setTimeout> | null = null;
    let appUrlListener: { remove: () => Promise<void> } | null = null;
    let browserFinishedListener: { remove: () => Promise<void> } | null = null;

    const cleanup = async () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (cancelTimerId) clearTimeout(cancelTimerId);
      await Promise.allSettled([
        appUrlListener?.remove(),
        browserFinishedListener?.remove(),
        Browser.close(),
      ].filter((operation): operation is Promise<void> => Boolean(operation)));
    };

    const settle = (session: Session | null, failure?: Error) => {
      if (settled) return;
      settled = true;
      void cleanup();
      if (failure || !session) {
        reject(failure || new Error("Google sign-in did not return a session."));
      } else {
        resolve(session);
      }
    };

    void (async () => {
      try {
        appUrlListener = await App.addListener("appUrlOpen", async ({ url }) => {
          let callbackUrl: URL;
          try {
            callbackUrl = new URL(url);
          } catch {
            return;
          }

          if (
            callbackUrl.protocol !== "com.isogrid.app:" ||
            callbackUrl.hostname !== "auth" ||
            callbackUrl.pathname !== "/callback"
          ) {
            return;
          }

          if (cancelTimerId) clearTimeout(cancelTimerId);
          const providerError = callbackUrl.searchParams.get("error_description") || callbackUrl.searchParams.get("error");
          if (providerError) {
            settle(null, new Error("Google sign-in was cancelled or could not be completed."));
            return;
          }

          const code = callbackUrl.searchParams.get("code");
          if (!code) {
            settle(null, new Error("Google did not return an authorization code. Please try again."));
            return;
          }

          const exchanged = await supabase.auth.exchangeCodeForSession(code);
          if (exchanged.error || !exchanged.data.session?.user) {
            settle(null, new Error("Google returned to ISO Pro, but the account session could not be completed. Please try again."));
            return;
          }

          settle(exchanged.data.session);
        });

        browserFinishedListener = await Browser.addListener("browserFinished", () => {
          // Give Capacitor's appUrlOpen callback time to arrive if Google just redirected to the app.
          cancelTimerId = setTimeout(() => {
            settle(null, new Error("Google sign-in was cancelled."));
          }, 1200);
        });

        timeoutId = setTimeout(() => {
          settle(null, new Error("Google sign-in took too long. Please try again."));
        }, AUTH_CALLBACK_TIMEOUT_MS);

        await Browser.open({ url: data.url });
      } catch (error: unknown) {
        settle(null, error instanceof Error ? error : new Error("Google sign-in could not be opened."));
      }
    })();
  });
}
