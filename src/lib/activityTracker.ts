import type { SupabaseClient } from "@supabase/supabase-js";

type ActivityEvent = {
  tenantId?: string | null;
  userId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
};

/** Activity history is paused; keep the call signature so core routes need no feature-specific branches. */
export async function recordActivity(_supabase: SupabaseClient, _event: ActivityEvent) {
  return;
}
