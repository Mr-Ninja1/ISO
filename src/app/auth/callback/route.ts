import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";

function callbackFailure(requestUrl: URL, reason: string) {
  const failureUrl = new URL("/auth/callback-failed", requestUrl.origin);
  failureUrl.searchParams.set("reason", reason);
  return NextResponse.redirect(failureUrl, 303);
}

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const providerError = requestUrl.searchParams.get("error_description") || requestUrl.searchParams.get("error");
  if (providerError) return callbackFailure(requestUrl, "provider_error");

  const code = requestUrl.searchParams.get("code");
  if (!code) return callbackFailure(requestUrl, "missing_code");

  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        },
      },
    },
  );

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.session?.user) {
    return callbackFailure(requestUrl, "code_exchange_failed");
  }

  return NextResponse.redirect(new URL("/auth/callback/complete", requestUrl.origin), 303);
}
