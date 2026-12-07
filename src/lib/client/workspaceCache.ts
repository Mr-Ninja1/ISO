"use client";

import { MY_FORMS_CATEGORY_FILTER } from "@/lib/workspacePayload";

export type WorkspaceTenantSummary = {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
};

export type WorkspaceCategorySummary = {
  id: string;
  name: string;
  sortOrder: number;
};

export type WorkspaceTemplateSummary = {
  id: string;
  title: string;
  updatedAt: string;
  categoryId: string | null;
  hasTemperatureInputs?: boolean;
  settings?: Record<string, unknown>;
};

export type WorkspaceData = {
  tenant: WorkspaceTenantSummary;
  categories: WorkspaceCategorySummary[];
  selectedCategoryId: string | null;
  templates: WorkspaceTemplateSummary[];
  isAdmin: boolean;
  role?: "ADMIN" | "MANAGER" | "AUDITOR" | "VIEWER" | "MEMBER";
  capabilities?: {
    canAccessSettings?: boolean;
    canCreateForms?: boolean;
    canManageCategories?: boolean;
    canManageStaff?: boolean;
  };
};

type WorkspaceCacheEnvelope = {
  ts: number;
  data: WorkspaceData;
};

const FORCE_REFETCH_PREFIX = "workspace-force-refetch:v1:";
const parsedWorkspaceCache = new Map<string, { raw: string; data: WorkspaceData }>();

/**
 * Online trust window for soft revalidate.
 * Long enough that tab/form opens stay cache-first; BackgroundSync + changes signature
 * still pick up multi-device creates without forcing a spinner on every switch.
 */
export const ONLINE_WORKSPACE_CACHE_TTL_MS = 120_000;
/** Offline / category-tab snapshots may stay longer; network revalidate when online. */
export const OFFLINE_WORKSPACE_CACHE_TTL_MS = 30 * 60_000;

export function workspaceCacheKey(userId: string | null, tenantSlug: string, categoryId: string | null) {
  return `workspace-cache:v2:${userId || "anon"}:${tenantSlug}:${categoryId || "all"}`;
}

/** Cheap fingerprint for pull-sync / UI equality checks (categories + templates). */
export function workspaceContentFingerprint(data: {
  selectedCategoryId?: string | null;
  categories?: Array<{ id: string; name?: string; sortOrder?: number }>;
  templates?: Array<{ id: string; updatedAt?: string; title?: string; categoryId?: string | null }>;
}): string {
  const cats = (data.categories || [])
    .map((c) => `${c.id}:${c.name ?? ""}:${c.sortOrder ?? 0}`)
    .sort()
    .join(",");
  const templates = (data.templates || [])
    .map((t) => `${t.id}:${t.updatedAt ?? ""}:${t.title ?? ""}:${t.categoryId ?? ""}`)
    .sort()
    .join(",");
  return `${data.selectedCategoryId ?? ""}|${cats}|${templates}`;
}

function forceRefetchKey(tenantSlug: string) {
  return `${FORCE_REFETCH_PREFIX}${tenantSlug}`;
}

/** Survive navigation so /workspace refetches even if it was unmounted during the mutation. */
export function markWorkspaceForceRefetch(tenantSlug: string) {
  if (typeof window === "undefined" || !tenantSlug) return;
  try {
    sessionStorage.setItem(forceRefetchKey(tenantSlug), String(Date.now()));
  } catch {
    // ignore
  }
}

export function consumeWorkspaceForceRefetch(tenantSlug: string): boolean {
  if (typeof window === "undefined" || !tenantSlug) return false;
  try {
    const raw = sessionStorage.getItem(forceRefetchKey(tenantSlug));
    if (!raw) return false;
    sessionStorage.removeItem(forceRefetchKey(tenantSlug));
    return true;
  } catch {
    return false;
  }
}

export function readWorkspaceCache(
  userId: string | null,
  tenantSlug: string,
  categoryId: string | null
): WorkspaceData | null {
  if (!tenantSlug) return null;
  try {
    const key = workspaceCacheKey(userId, tenantSlug, categoryId);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const cached = parsedWorkspaceCache.get(key);
    if (cached?.raw === raw) return cached.data;
    const parsed = JSON.parse(raw) as WorkspaceCacheEnvelope;
    if (!parsed?.data || typeof parsed.ts !== "number") return null;
    parsedWorkspaceCache.set(key, { raw, data: parsed.data });
    return parsed.data;
  } catch {
    return null;
  }
}

export function readWorkspaceCacheResolved(
  userId: string | null,
  tenantSlug: string,
  categoryId: string | null
): WorkspaceData | null {
  return readWorkspaceCache(userId, tenantSlug, categoryId) ?? readWorkspaceCache(userId, tenantSlug, null);
}

export function writeWorkspaceCache(
  userId: string | null,
  tenantSlug: string,
  categoryId: string | null,
  data: WorkspaceData,
  options?: { silent?: boolean }
) {
  if (!tenantSlug) return;
  try {
    const payload: WorkspaceCacheEnvelope = { ts: Date.now(), data };
    const key = workspaceCacheKey(userId, tenantSlug, categoryId);
    const raw = JSON.stringify(payload);
    localStorage.setItem(key, raw);
    parsedWorkspaceCache.set(key, { raw, data });
    if (typeof window !== "undefined" && !options?.silent) {
      window.dispatchEvent(
        new CustomEvent("workspace-cache-updated", {
          detail: { tenantSlug, categoryId },
        })
      );
    }
  } catch {
    // ignore quota errors
  }
}

function listTenantCacheKeys(userId: string | null, tenantSlug: string): Array<{ key: string; categoryId: string | null }> {
  const prefix = `workspace-cache:v2:${userId || "anon"}:${tenantSlug}:`;
  const out: Array<{ key: string; categoryId: string | null }> = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    out.push({ key, categoryId: suffix === "all" ? null : suffix });
  }
  return out;
}

function readEnvelope(key: string): WorkspaceCacheEnvelope | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceCacheEnvelope;
    if (!parsed?.data) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Upsert a template into every matching workspace cache slot without wiping.
 * - `all` cache always gets the template
 * - category caches only keep templates for that category
 */
export function patchWorkspaceTemplateCaches(
  userId: string | null,
  tenantSlug: string,
  nextTemplate: WorkspaceTemplateSummary,
  options?: { replaceLocalId?: string | null }
) {
  if (!tenantSlug || typeof window === "undefined") return;

  const replaceId = options?.replaceLocalId || null;
  const keys = listTenantCacheKeys(userId, tenantSlug);
  if (!keys.length) {
    // Seed a minimal all-cache so the form appears even before first workspace paint.
    const seed: WorkspaceData = {
      tenant: { id: "", name: tenantSlug, slug: tenantSlug, logoUrl: null },
      categories: [],
      selectedCategoryId: null,
      templates: [nextTemplate],
      isAdmin: false,
    };
    writeWorkspaceCache(userId, tenantSlug, null, seed);
  } else {
    for (const { key, categoryId } of keys) {
      const envelope = readEnvelope(key);
      if (!envelope?.data) continue;

      const current = Array.isArray(envelope.data.templates) ? envelope.data.templates : [];
      const withoutOld = current.filter(
        (t) => t.id !== nextTemplate.id && (!replaceId || t.id !== replaceId)
      );

      const slotMatches =
        categoryId == null ||
        categoryId === MY_FORMS_CATEGORY_FILTER ||
        categoryId === nextTemplate.categoryId ||
        nextTemplate.categoryId == null;

      const nextTemplates = slotMatches
        ? [nextTemplate, ...withoutOld].sort(
            (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
          )
        : withoutOld;

      writeWorkspaceCache(
        userId,
        tenantSlug,
        categoryId,
        {
          ...envelope.data,
          templates: nextTemplates,
        },
        { silent: true }
      );
    }
  }

  // The create flow returns to My forms or the new template's folder. Those
  // category caches may not exist yet on a device that has only warmed All.
  // Derive them from the tenant snapshot so that the new item paints immediately.
  const allCache = readWorkspaceCache(userId, tenantSlug, null);
  if (allCache) {
    const missingMyForms = !readWorkspaceCache(userId, tenantSlug, MY_FORMS_CATEGORY_FILTER);
    if (missingMyForms) {
      const templates = allCache.templates.filter((template) => !template.categoryId);
      writeWorkspaceCache(userId, tenantSlug, MY_FORMS_CATEGORY_FILTER, {
        ...allCache,
        selectedCategoryId: null,
        templates,
      }, { silent: true });
    }
    if (nextTemplate.categoryId && !readWorkspaceCache(userId, tenantSlug, nextTemplate.categoryId)) {
      const templates = allCache.templates.filter((template) => template.categoryId === nextTemplate.categoryId);
      writeWorkspaceCache(userId, tenantSlug, nextTemplate.categoryId, {
        ...allCache,
        selectedCategoryId: nextTemplate.categoryId,
        templates,
      }, { silent: true });
    }
  }

  window.dispatchEvent(
    new CustomEvent("workspace-cache-updated", {
      detail: { tenantSlug, categoryId: nextTemplate.categoryId },
    })
  );
}

/** Upsert a category into all tenant workspace cache slots without wiping. */
export function patchWorkspaceCategoryCaches(
  userId: string | null,
  tenantSlug: string,
  nextCategory: WorkspaceCategorySummary,
  options?: { remove?: boolean }
) {
  if (!tenantSlug || typeof window === "undefined") return;

  const keys = listTenantCacheKeys(userId, tenantSlug);
  if (!keys.length) {
    const seed: WorkspaceData = {
      tenant: { id: "", name: tenantSlug, slug: tenantSlug, logoUrl: null },
      categories: options?.remove ? [] : [nextCategory],
      selectedCategoryId: null,
      templates: [],
      isAdmin: false,
    };
    writeWorkspaceCache(userId, tenantSlug, null, seed);
    return;
  }

  for (const { categoryId } of keys) {
    const data = readWorkspaceCache(userId, tenantSlug, categoryId);
    if (!data) continue;
    const without = (data.categories || []).filter((c) => c.id !== nextCategory.id);
    const categories = options?.remove
      ? without
      : [...without, nextCategory].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));

    writeWorkspaceCache(
      userId,
      tenantSlug,
      categoryId,
      {
        ...data,
        categories,
      },
      { silent: true }
    );
  }

  window.dispatchEvent(
    new CustomEvent("workspace-cache-updated", {
      detail: { tenantSlug, categoryId: null },
    })
  );
}

/** Remove a template from all tenant caches (e.g. after delete). */
export function removeWorkspaceTemplateFromCaches(
  userId: string | null,
  tenantSlug: string,
  templateId: string
) {
  if (!tenantSlug || !templateId || typeof window === "undefined") return;
  for (const { categoryId } of listTenantCacheKeys(userId, tenantSlug)) {
    const data = readWorkspaceCache(userId, tenantSlug, categoryId);
    if (!data) continue;
    const templates = (data.templates || []).filter((t) => t.id !== templateId);
    if (templates.length === (data.templates || []).length) continue;
    writeWorkspaceCache(userId, tenantSlug, categoryId, { ...data, templates }, { silent: true });
  }
  window.dispatchEvent(
    new CustomEvent("workspace-cache-updated", {
      detail: { tenantSlug, categoryId: null },
    })
  );
}
