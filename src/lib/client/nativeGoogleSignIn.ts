import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

const NATIVE_AUTH_REDIRECT = "com.isogrid.app://auth/callback";
const AUTH_CALLBACK_TIMEOUT_MS = 2 * 60 * 1000;
const AUTH_EXCHANGE_TIMEOUT_MS = 30 * 1000;
// Android can take a few seconds to foreground the app after the browser hands
// off the custom-scheme callback, especially on tablets and slower devices.
const BROWSER_HANDOFF_GRACE_MS = 15 * 1000;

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
    let appStateListener: { remove: () => Promise<void> } | null = null;
    let browserFinishedListener: { remove: () => Promise<void> } | null = null;
    let handledCallback = "";

    const cleanup = async () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (cancelTimerId) clearTimeout(cancelTimerId);
      delete (window as Window & { __ISO_PRO_NATIVE_AUTH_CALLBACK__?: (url: string) => void }).__ISO_PRO_NATIVE_AUTH_CALLBACK__;
      await Promise.allSettled([
        appUrlListener?.remove(),
        appStateListener?.remove(),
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

    const completeAuthorization = async (code: string, providerError = "") => {
      if (settled) return;
      if (handledCallback && handledCallback === code) return;
      handledCallback = code || "callback-without-code";
      if (cancelTimerId) clearTimeout(cancelTimerId);

      if (providerError) {
        settle(null, new Error("Google sign-in was cancelled or could not be completed."));
        return;
      }
      if (!code) {
        settle(null, new Error("Google did not return an authorization code. Please try again."));
        return;
      }

      let exchangeTimeoutId: ReturnType<typeof setTimeout> | null = null;
      try {
        const exchanged = await Promise.race([
          supabase.auth.exchangeCodeForSession(code),
          new Promise<never>((_, rejectExchange) => {
            exchangeTimeoutId = setTimeout(
              () => rejectExchange(new Error("Google returned to ISO Pro, but the session exchange timed out. Check your connection and try again.")),
              AUTH_EXCHANGE_TIMEOUT_MS,
            );
          }),
        ]);
        if (exchanged.error || !exchanged.data.session?.user) {
          settle(null, new Error("Google returned to ISO Pro, but the account session could not be completed. Please try again."));
          return;
        }
        settle(exchanged.data.session);
      } catch (error: unknown) {
        settle(null, error instanceof Error ? error : new Error("Google returned to ISO Pro, but the account session could not be completed."));
      } finally {
        if (exchangeTimeoutId) clearTimeout(exchangeTimeoutId);
      }
    };

    const handleCallbackUrl = async (rawUrl: string) => {
      let callbackUrl: URL;
      try {
        callbackUrl = new URL(rawUrl);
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

      await completeAuthorization(
        callbackUrl.searchParams.get("code") || "",
        callbackUrl.searchParams.get("error_description") || callbackUrl.searchParams.get("error") || "",
      );
    };

    void (async () => {
      try {
        (window as Window & { __ISO_PRO_NATIVE_AUTH_CALLBACK__?: (code: string, error: string) => void }).__ISO_PRO_NATIVE_AUTH_CALLBACK__ = (code, providerError) => {
          const callbackBeforeDispatch = handledCallback;
          void completeAuthorization(code, providerError);
          window.setTimeout(() => {
            if (!settled && handledCallback === callbackBeforeDispatch) {
              settle(null, new Error("ISO Pro received a sign-in link it could not recognize. Please restart sign-in."));
            }
          }, 1500);
        };

        appUrlListener = await App.addListener("appUrlOpen", ({ url }) => handleCallbackUrl(url));

        // Some Android browser/app combinations foreground the activity with
        // the callback intent but don't deliver appUrlOpen to the active WebView.
        appStateListener = await App.addListener("appStateChange", async ({ isActive }) => {
          if (!isActive) return;
          const launch = await App.getLaunchUrl();
          if (launch?.url) await handleCallbackUrl(launch.url);
        });

        browserFinishedListener = await Browser.addListener("browserFinished", () => {
          // Give Capacitor's appUrlOpen callback time to arrive if Google just redirected to the app.
          cancelTimerId = setTimeout(() => {
            settle(null, new Error("Google sign-in was cancelled."));
          }, BROWSER_HANDOFF_GRACE_MS);
        });

        timeoutId = setTimeout(() => {
          settle(null, new Error("Google sign-in took too long. Please try again."));
        }, AUTH_CALLBACK_TIMEOUT_MS);

        const launch = await App.getLaunchUrl();
        if (launch?.url) await handleCallbackUrl(launch.url);

        await Browser.open({ url: data.url });
      } catch (error: unknown) {
        settle(null, error instanceof Error ? error : new Error("Google sign-in could not be opened."));
      }
    })();
  });
}
