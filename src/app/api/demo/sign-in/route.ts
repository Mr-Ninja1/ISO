import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export async function POST() {
  const email = process.env.DEMO_WORKSPACE_EMAIL?.trim();
  const password = process.env.DEMO_WORKSPACE_PASSWORD;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!email || !password) {
    return NextResponse.json({ error: "Demo workspace is not configured." }, { status: 503 });
  }
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.json({ error: "Server storage is not configured." }, { status: 503 });
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.session || !data.user) {
    return NextResponse.json({ error: "Could not sign in to the demo workspace." }, { status: 401 });
  }

  return NextResponse.json({
    session: data.session,
    user: {
      id: data.user.id,
      email: data.user.email || email,
    },
  });
}
