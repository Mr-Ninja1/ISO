"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type SignatureCanvas from "react-signature-canvas";
import { SIGNATURE_CANVAS_PEN } from "@/lib/signatureCanvasProps";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import {
  type Control,
  Controller,
  type FieldErrors,
  type UseFormRegister,
  useFieldArray,
  useForm,
  useWatch,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type {
  FormSchemaV1,
  FieldDef,
  DisplayField,
  TempField,
  DynamicTableField,
  FormSection,
  FormStyle,
} from "@/types/forms";
import { displayAlignClass, displayFieldText, displayVariantClass } from "@/lib/displayFieldStyles";
import {
  fieldCardShellClass,
  formStyleTokens,
  isCompactDisplayField,
  sectionFieldsGridClass,
} from "@/lib/fieldLayout";
import { buildDefaultValues, buildZodSchema, mergeDraftValuesIntoDefaults } from "@/lib/schemaDrivenForm";
import { MAX_GRID_ROWS } from "@/lib/gridLayout";
import { NotificationModal } from "@/components/NotificationModal";
import { GridField } from "@/components/forms/GridField";
import {
  addOfflineSubmittedForm,
  flushAuditSyncQueue,
  notifyAuditOutboxChanged,
} from "@/lib/client/auditSyncQueue";
import { isAppOffline } from "@/lib/client/appOffline";
import { apiUrl } from "@/lib/client/apiBase";
import { enqueueTemplateSync } from "@/lib/client/templateSyncQueue";
import { collectTemperatureAlerts, type TemperatureAlert } from "@/lib/temperatureMonitoring";
import { dbClearDraft, dbGetDraft, dbPutDraft, dbEnqueueOutbox } from "@/lib/client/formsDb";
import { upsertCachedAuditRow } from "@/lib/client/auditsListCache";
import { writeAuditReportSnapshot } from "@/lib/client/auditReportSnapshot";
import {
  resolveClientSubmissionId,
  withClientSubmissionId,
} from "@/lib/submissionMeta";
import { isDraftPayloadDirty } from "@/lib/client/draftPayloadDirty";
import { pushTenantRoute } from "@/lib/client/tenantNavigation";
import {
  buildStaticSeedRowPatches,
  schemaHasStaticColumns,
  withUpdatedStaticSeedRows,
} from "@/lib/staticSeedRows";
import { writeAuditTemplateCache } from "@/lib/client/auditTemplateCache";
import { compressPhotoEvidence } from "@/lib/photoEvidenceImage";
import {
  markInteractiveNav,
  scheduleIdleWork,
  shouldPauseBackgroundWork,
  waitForInteractiveNavClear,
} from "@/lib/client/interactionGate";

type Props = {
  tenantSlug: string;
  tenantName?: string;
  tenantLogoUrl?: string | null;
  templateId: string;
  initialAuditId?: string;
  schema: FormSchemaV1;
};

type FormValues = Record<string, unknown>;

const DEFAULT_EVIDENCE_FIELD_ID = "__default_photo_evidence";
const LOCAL_DRAFT_SYNC_IMAGE_LIMIT = 64 * 1024;
const LOCAL_DRAFT_SYNC_READ_LIMIT = 256 * 1024;
const localDraftWriteGeneration = new Map<string, number>();

function hasLargeInlineImage(value: unknown, limit: number) {
  const pending: unknown[] = [value];
  const seen = new WeakSet<object>();
  let imageCharacters = 0;

  while (pending.length) {
    const current = pending.pop();
    if (typeof current === "string") {
      if (current.startsWith("data:image/")) {
        imageCharacters += current.length;
        if (imageCharacters > limit) return true;
      }
      continue;
    }
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
    } else {
      for (const item of Object.values(current as Record<string, unknown>)) pending.push(item);
    }
  }

  return false;
}

function ensureDefaultPhotoEvidence(schema: FormSchemaV1): FormSchemaV1 {
  const sections: FormSection[] =
    Array.isArray(schema.sections) && schema.sections.length
      ? schema.sections.map((s) =>
          s.type === "fields"
            ? { ...s, fields: [...s.fields] }
            : { ...s, columns: [...s.columns] }
        )
      : [{ type: "fields", title: "Fields", fields: [...(schema.fields ?? [])] }];

  const hasPhoto = sections.some(
    (section) =>
      section.type === "fields" &&
      section.fields.some((field) => field.isActive !== false && field.type === "photo")
  );

  if (hasPhoto) {
    return { ...schema, sections };
  }

  const evidenceField: FieldDef = {
    id: DEFAULT_EVIDENCE_FIELD_ID,
    type: "photo",
    label: "Photo evidence",
    required: false,
    isActive: true,
    helpText: "Capture evidence photo for this form.",
  };

  const footerIndex = sections.findIndex(
    (section) => section.type === "fields" && /footer/i.test(section.title || "")
  );

  if (footerIndex >= 0 && sections[footerIndex].type === "fields") {
    sections[footerIndex] = {
      ...sections[footerIndex],
      fields: [...sections[footerIndex].fields, evidenceField],
    };
  } else {
    sections.push({ type: "fields", title: "Evidence", fields: [evidenceField] });
  }

  return {
    ...schema,
    sections,
  };
}


function draftCacheKey(userId: string | null, tenantSlug: string, templateId: string, auditId?: string | null) {
  const base = `audit-local-draft:v1:${userId || "anon"}:${tenantSlug}:${templateId}`;
  return auditId ? `${base}:${auditId}` : base;
}

function draftFetchCooldownKey(userId: string | null, tenantSlug: string, templateId: string) {
  return `audit-draft-fetch-cooldown:v1:${userId || "anon"}:${tenantSlug}:${templateId}`;
}

function shouldSkipDraftFetch(userId: string | null, tenantSlug: string, templateId: string, ttlMs: number) {
  try {
    const raw = localStorage.getItem(draftFetchCooldownKey(userId, tenantSlug, templateId));
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts < ttlMs;
  } catch {
    return false;
  }
}

function markDraftFetch(userId: string | null, tenantSlug: string, templateId: string) {
  try {
    localStorage.setItem(draftFetchCooldownKey(userId, tenantSlug, templateId), String(Date.now()));
  } catch {
    // ignore
  }
}

function writeQueuedNotice(tenantSlug: string, notice: string) {
  try {
    localStorage.setItem(`workspace-notice:v1:${tenantSlug}`, notice);
  } catch {
    // ignore
  }
}

function scheduleBackgroundTask(task: () => void, delayMs: number) {
  let idleId: number | null = null;
  const timeoutId = window.setTimeout(() => {
    if ("requestIdleCallback" in window) {
      idleId = (window as any).requestIdleCallback(task, { timeout: 1200 });
      return;
    }
    task();
  }, delayMs);

  return () => {
    window.clearTimeout(timeoutId);
    if (idleId !== null && "cancelIdleCallback" in window) {
      (window as any).cancelIdleCallback(idleId);
    }
  };
}

async function writeLocalDraft(
  userId: string | null,
  tenantSlug: string,
  templateId: string,
  values: FormValues,
  auditId?: string | null,
  options?: { durable?: boolean; schema?: FormSchemaV1 }
): Promise<void> {
  const payload = values as Record<string, unknown>;
  const key = draftCacheKey(userId, tenantSlug, templateId, auditId);
  const generation = (localDraftWriteGeneration.get(key) || 0) + 1;
  localDraftWriteGeneration.set(key, generation);
  const indexedDbRow = {
    tenantSlug,
    templateId,
    auditId: auditId || null,
    payload,
  };

  // Large images belong in IndexedDB. Avoid serializing and synchronously writing them
  // to localStorage on every autosave; clear any older duplicate after the durable write.
  if (options?.durable !== false && hasLargeInlineImage(payload, LOCAL_DRAFT_SYNC_IMAGE_LIMIT)) {
    await dbPutDraft(indexedDbRow);
    if (localDraftWriteGeneration.get(key) === generation) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore storage failures
      }
    }
    return;
  }

  const serializedDraft = JSON.stringify({ ts: Date.now(), values: payload, auditId: auditId || null });
  // Drafts above the fast-path read limit must live only in IndexedDB. Keeping an
  // older small localStorage copy would mask the newer full payload during restore.
  if (options?.durable !== false && serializedDraft.length > LOCAL_DRAFT_SYNC_READ_LIMIT) {
    await dbPutDraft(indexedDbRow);
    if (localDraftWriteGeneration.get(key) === generation) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore storage failures
      }
    }
    return;
  }

  try {
    localStorage.setItem(key, serializedDraft);
  } catch {
    // ignore
  }

  if (options?.durable !== false) {
    // Resolve only after IndexedDB confirms the durable write.
    await dbPutDraft(indexedDbRow);
  }
}

function clearLocalDraft(userId: string | null, tenantSlug: string, templateId: string, auditId?: string | null) {
  const key = draftCacheKey(userId, tenantSlug, templateId, auditId);
  localDraftWriteGeneration.set(key, (localDraftWriteGeneration.get(key) || 0) + 1);
  try {
    localStorage.removeItem(key);
    if (auditId) {
      const legacyKey = draftCacheKey(userId, tenantSlug, templateId);
      const legacy = readLocalDraftAtKey(legacyKey);
      if (legacy && (legacy.auditId === auditId || legacy.auditId == null)) localStorage.removeItem(legacyKey);
    }
  } catch {
    // ignore
  }
  void dbClearDraft(tenantSlug, templateId, auditId);
}

function readLocalDraftAtKey(key: string): { ts: number; values: FormValues; auditId: string | null } | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > LOCAL_DRAFT_SYNC_READ_LIMIT) return null;
    const parsed = JSON.parse(raw) as { ts?: number; values?: FormValues; auditId?: string | null };
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.ts !== "number" || !Number.isFinite(parsed.ts)) return null;
    if (!parsed.values || typeof parsed.values !== "object") return null;
    return { ts: parsed.ts, values: parsed.values, auditId: parsed.auditId || null };
  } catch {
    return null;
  }
}

function readLocalDraft(
  userId: string | null,
  tenantSlug: string,
  templateId: string,
  auditId?: string | null,
): { ts: number; values: FormValues; auditId: string | null } | null {
  const scoped = auditId
    ? readLocalDraftAtKey(draftCacheKey(userId, tenantSlug, templateId, auditId))
    : null;
  if (scoped) return scoped;

  const legacy = readLocalDraftAtKey(draftCacheKey(userId, tenantSlug, templateId));
  if (auditId && legacy && legacy.auditId != null && legacy.auditId !== auditId) return null;
  return legacy;
}

async function readLocalDraftAsync(
  tenantSlug: string,
  templateId: string,
  auditId?: string | null,
): Promise<{ ts: number; values: FormValues; auditId: string | null } | null> {
  const row = await dbGetDraft(tenantSlug, templateId, auditId);
  if (!row) return null;
  return { ts: row.updatedAtLocal, values: row.payload as FormValues, auditId: row.auditId || null };
}

function normalizePhotoValue(value: unknown) {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return [value];
  }
  return [] as string[];
}

export function FormRenderer({ tenantSlug, tenantName, tenantLogoUrl, templateId, initialAuditId, schema }: Props) {
  const router = useRouter();
  const { session, user } = useAuth();
  const currentUserId = user?.id || session?.user?.id || null;
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [isLoadingDraft, setIsLoadingDraft] = useState(false);
  // Paint the form immediately with schema defaults; draft overlay is sync (localStorage)
  // or best-effort async (IndexedDB) without blocking first paint.
  const [formHydrated, setFormHydrated] = useState(true);
  const [draftAuditId, setDraftAuditId] = useState<string | null>(null);
  const [activeStaffName, setActiveStaffName] = useState<string>("");
  const [notification, setNotification] = useState<{ title: string; message: string; tone?: "default" | "success" | "warning" | "error" } | null>(null);
  const [correctiveAction, setCorrectiveAction] = useState("");
  const [lastAutoSavedAt, setLastAutoSavedAt] = useState<number | null>(null);
  const [draftSaveError, setDraftSaveError] = useState(false);
  const [lastTemplateSeedSavedAt, setLastTemplateSeedSavedAt] = useState<number | null>(null);
  const [liveSchema, setLiveSchema] = useState<FormSchemaV1>(schema);
  const skipAutosaveWatchRef = useRef(true);
  const autoSaveInFlightRef = useRef(false);
  const autoSavePauseUntilRef = useRef(0);
  const suppressLocalDraftWriteUntilRef = useRef(0);
  const localDraftWriteTimerRef = useRef<number | null>(null);
  const seedRowsSyncTimerRef = useRef<number | null>(null);
  const seedRowsSyncInFlightRef = useRef(false);
  const submitInFlightRef = useRef(false);
  const pendingSeedPatchesRef = useRef<Array<{
    sectionId: string;
    seedRows: import("@/types/forms").GridSection["seedRows"];
  }> | null>(null);
  const liveSchemaRef = useRef(liveSchema);

  useEffect(() => {
    liveSchemaRef.current = liveSchema;
  }, [liveSchema]);

  useEffect(() => {
    setLiveSchema(schema);
    liveSchemaRef.current = schema;
    pendingSeedPatchesRef.current = null;
  }, [schema, templateId]);

  const effectiveSchema = useMemo(() => ensureDefaultPhotoEvidence(liveSchema), [liveSchema]);
  const formStyle = (liveSchema.meta?.formStyle || schema.meta?.formStyle || "default") as FormStyle;
  const styleTokens = formStyleTokens(formStyle);

  const zodSchema = useMemo(() => buildZodSchema(effectiveSchema), [effectiveSchema]);
  const defaultValues = useMemo(() => buildDefaultValues(effectiveSchema), [effectiveSchema]);
  const defaultValuesRef = useRef(defaultValues);
  defaultValuesRef.current = defaultValues;
  const hasStaticColumns = useMemo(() => schemaHasStaticColumns(effectiveSchema), [effectiveSchema]);

  const form = useForm<FormValues>({
    resolver: zodResolver(zodSchema),
    defaultValues,
    mode: "onBlur",
  });

  const sections: FormSection[] = Array.isArray(effectiveSchema.sections) && effectiveSchema.sections.length
    ? effectiveSchema.sections
    : [{ type: "fields", fields: effectiveSchema.fields ?? [] }];

  const visibleSections: FormSection[] = useMemo(
    () =>
      sections
        .map((section) => {
          if (section.type === "fields") {
            return {
              ...section,
              fields: section.fields.filter((f) => f.isActive !== false),
            };
          }
          return {
            ...section,
            columns: section.columns.filter((c) => c.isActive !== false),
          };
        })
        .filter((section) => (section.type === "fields" ? section.fields.length > 0 : section.columns.length > 0)),
    [sections]
  );

  function safeReset(nextValues: FormValues) {
    // Let rehydration settle before persisting values observed by the form watcher.
    suppressLocalDraftWriteUntilRef.current = Date.now() + 1200;
    form.reset(nextValues);
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem("active-staff-profile:v1");
      if (!raw) return;
      const parsed = JSON.parse(raw) as { tenantSlug?: string | null; name?: string | null };
      if (parsed?.tenantSlug && parsed.tenantSlug !== tenantSlug) return;
      if (typeof parsed?.name === "string" && parsed.name.trim()) {
        setActiveStaffName(parsed.name.trim());
      }
    } catch {
      // ignore
    }
  }, [tenantSlug]);

  useEffect(() => {
    let alive = true;

    const finishHydration = (values: FormValues, auditId: string | null) => {
      if (!alive) return;
      setDraftAuditId(auditId);
      safeReset(mergeDraftValuesIntoDefaults(effectiveSchema, defaultValuesRef.current, values));
      setFormHydrated(true);
    };

    const local = readLocalDraft(currentUserId, tenantSlug, templateId, initialAuditId);
    if (local) {
      finishHydration(local.values, local.auditId || null);
      return;
    }

    // No sync draft: keep defaults visible (already hydrated). Pull IndexedDB in the
    // background and apply only if the user has not started editing.
    void (async () => {
      let fromDb: Awaited<ReturnType<typeof readLocalDraftAsync>> = null;
      try {
        fromDb = await readLocalDraftAsync(tenantSlug, templateId, initialAuditId);
      } catch {
        // Keep the form usable when IndexedDB is unavailable or temporarily blocked.
      }
      if (!alive) return;
      if (!fromDb) return;
      if (form.formState.isDirty) return;
      if (initialAuditId && fromDb.auditId && fromDb.auditId !== initialAuditId) return;
      finishHydration(fromDb.values, fromDb.auditId || null);
    })();

    return () => {
      alive = false;
    };
    // Rehydrate only when the run context changes — not when live seedRows update on the template.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId, tenantSlug, currentUserId, initialAuditId]);

  // Drafts are stored on this device only (localStorage + IndexedDB), not synced to the server.
  useEffect(() => {
    setIsLoadingDraft(false);
  }, [templateId, tenantSlug, initialAuditId]);

  // Persist local draft quickly on edits — subscribe without re-rendering the whole form.
  useEffect(() => {
    if (isLoadingDraft) return;
    if (!tenantSlug || !templateId) return;
    if (!currentUserId && !session?.access_token) return;

    const scheduleDraftWrite = () => {
      if (localDraftWriteTimerRef.current !== null) {
        window.clearTimeout(localDraftWriteTimerRef.current);
        localDraftWriteTimerRef.current = null;
      }
      const delay = Math.max(500, suppressLocalDraftWriteUntilRef.current - Date.now());
      localDraftWriteTimerRef.current = window.setTimeout(() => {
        localDraftWriteTimerRef.current = null;
        const latest = form.getValues();
        if (!isDraftPayloadDirty(latest as Record<string, unknown>, effectiveSchema, defaultValuesRef.current)) {
          return;
        }
        setDraftSaveError(false);
        setIsAutoSaving(true);
        void writeLocalDraft(currentUserId, tenantSlug, templateId, latest, draftAuditId, { durable: true })
          .then(() => setLastAutoSavedAt(Date.now()))
          .catch(() => setDraftSaveError(true))
          .finally(() => setIsAutoSaving(false));
      }, delay);
    };

    const flushPendingDraft = () => {
      if (localDraftWriteTimerRef.current === null) return;
      window.clearTimeout(localDraftWriteTimerRef.current);
      localDraftWriteTimerRef.current = null;
      if (submitInFlightRef.current) return;

      const latest = form.getValues();
      if (!isDraftPayloadDirty(latest as Record<string, unknown>, effectiveSchema, defaultValuesRef.current)) return;
      void writeLocalDraft(currentUserId, tenantSlug, templateId, latest, draftAuditId, { durable: true })
        .then(() => setLastAutoSavedAt(Date.now()))
        .catch(() => setDraftSaveError(true));
    };

    const subscription = form.watch(() => {
      scheduleDraftWrite();
    });
    window.addEventListener("pagehide", flushPendingDraft);

    return () => {
      window.removeEventListener("pagehide", flushPendingDraft);
      subscription.unsubscribe();
      flushPendingDraft();
    };
  }, [isLoadingDraft, tenantSlug, templateId, currentUserId, draftAuditId, form, session?.access_token, effectiveSchema]);

  function writeTemplateSeedCache(nextSchema: FormSchemaV1) {
    if (!tenantSlug || !templateId) return;
    if (shouldPauseBackgroundWork()) {
      scheduleIdleWork(() => writeTemplateSeedCache(nextSchema), 400);
      return;
    }
    writeAuditTemplateCache(tenantSlug, templateId, {
      tenant: {
        slug: tenantSlug,
        name: tenantName || tenantSlug,
        logoUrl: tenantLogoUrl ?? null,
      },
      template: {
        id: templateId,
        title: nextSchema.title || schema.title || "Form",
        schema: nextSchema,
        updatedAt: new Date().toISOString(),
      },
    });
    setLastTemplateSeedSavedAt(Date.now());
  }

  async function persistStaticSeedRowsToTemplate(
    values: FormValues,
    options?: { allowLiveSchemaUpdate?: boolean; queueOnly?: boolean },
  ) {
    if (!tenantSlug || !templateId) return false;
    if (!schemaHasStaticColumns(liveSchemaRef.current)) return false;

    const allowLiveSchemaUpdate = Boolean(options?.allowLiveSchemaUpdate);
    const patches = buildStaticSeedRowPatches(liveSchemaRef.current, values as Record<string, unknown>);
    if (patches.length) {
      pendingSeedPatchesRef.current = patches;
      const { schema: nextSchema, changed } = withUpdatedStaticSeedRows(
        liveSchemaRef.current,
        values as Record<string, unknown>,
      );
      if (changed) {
        // Keep ref current for the next patch, but never rebuild Zod/UI mid-typing —
        // setLiveSchema + sync template stringify was freezing static-column edits.
        liveSchemaRef.current = nextSchema;
        if (allowLiveSchemaUpdate && !shouldPauseBackgroundWork()) {
          setLiveSchema(nextSchema);
        }
        scheduleIdleWork(() => writeTemplateSeedCache(nextSchema), 0);
      }
    }

    const toSync = pendingSeedPatchesRef.current;
    if (!toSync?.length) return false;

    const accessToken = session?.access_token;
    const queueStaticSeedRows = () => {
      enqueueTemplateSync({
        mode: "update-seed-rows",
        payload: {
          tenantSlug,
          templateId,
          sections: toSync,
        },
      });
    };

    if (options?.queueOnly) {
      queueStaticSeedRows();
      return true;
    }

    if (!accessToken || isAppOffline()) {
      queueStaticSeedRows();
      return true;
    }
    if (seedRowsSyncInFlightRef.current) {
      queueStaticSeedRows();
      return true;
    }
    if (shouldPauseBackgroundWork() && !allowLiveSchemaUpdate) {
      queueStaticSeedRows();
      return true;
    }

    seedRowsSyncInFlightRef.current = true;
    try {
      const res = await fetch(apiUrl("/api/templates/update-seed-rows"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          tenantSlug,
          templateId,
          sections: toSync,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        pendingSeedPatchesRef.current = null;
        if (json?.schema && typeof json.schema === "object") {
          const serverSchema = json.schema as FormSchemaV1;
          liveSchemaRef.current = serverSchema;
          if (allowLiveSchemaUpdate && !shouldPauseBackgroundWork()) {
            setLiveSchema(serverSchema);
          }
          scheduleIdleWork(() => writeTemplateSeedCache(serverSchema), 0);
        }
      } else {
        queueStaticSeedRows();
      }
      return res.ok;
    } catch {
      queueStaticSeedRows();
      return false;
    } finally {
      seedRowsSyncInFlightRef.current = false;
    }
  }

  // Persist prepared static column text onto the template (cross-device), off the typing path.
  useEffect(() => {
    if (!formHydrated || isLoadingDraft) return;
    if (!tenantSlug || !templateId) return;
    if (!hasStaticColumns && !pendingSeedPatchesRef.current?.length) return;

    const scheduleSeedPersist = () => {
      if (Date.now() < suppressLocalDraftWriteUntilRef.current) return;
      if (seedRowsSyncTimerRef.current !== null) {
        window.clearTimeout(seedRowsSyncTimerRef.current);
        seedRowsSyncTimerRef.current = null;
      }
      seedRowsSyncTimerRef.current = window.setTimeout(() => {
        if (shouldPauseBackgroundWork()) return;
        const values = form.getValues();
        const patches = buildStaticSeedRowPatches(liveSchemaRef.current, values as Record<string, unknown>);
        if (!patches.length && !pendingSeedPatchesRef.current?.length) return;
        void persistStaticSeedRowsToTemplate(values, { allowLiveSchemaUpdate: false });
      }, 1600);
    };

    const subscription = form.watch(() => {
      if (!hasStaticColumns && !pendingSeedPatchesRef.current?.length) return;
      scheduleSeedPersist();
    });

    return () => {
      subscription.unsubscribe();
      if (seedRowsSyncTimerRef.current !== null) {
        window.clearTimeout(seedRowsSyncTimerRef.current);
        seedRowsSyncTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formHydrated, isLoadingDraft, tenantSlug, templateId, session?.access_token, hasStaticColumns, form]);

  // Flush seed patches when leaving the page — after paint, never on the click frame.
  useEffect(() => {
    const flushOnLeave = () => {
      markInteractiveNav(2800);
      if (seedRowsSyncTimerRef.current !== null) {
        window.clearTimeout(seedRowsSyncTimerRef.current);
        seedRowsSyncTimerRef.current = null;
      }
      scheduleIdleWork(() => {
        const values = form.getValues();
        void persistStaticSeedRowsToTemplate(values, { allowLiveSchemaUpdate: false });
      }, 50);
    };
    window.addEventListener("pagehide", flushOnLeave);
    return () => window.removeEventListener("pagehide", flushOnLeave);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, tenantSlug, templateId]);

  async function persistAudit(
    values: FormValues,
    mode: "submit" | "draft",
    options?: { silent?: boolean }
  ) {
    const silent = Boolean(options?.silent);
    const accessToken = session?.access_token;
    if (!accessToken) {
      if (!silent) {
        setNotification({
          title: "Sign in required",
          message: "Your session is missing or expired. Please sign in again to continue.",
          tone: "warning",
        });
      }
      router.push("/login");
      return false;
    }

    const temperatureAlerts = collectTemperatureAlerts(
      effectiveSchema,
      values as Record<string, unknown>
    );
    const normalizedCorrectiveAction = correctiveAction.trim();
    const clientSubmissionId = resolveClientSubmissionId({
      tenantSlug,
      templateId,
      draftAuditId,
      existingPayload: values,
    });
    const payloadWithMeta: FormValues = withClientSubmissionId(
      {
        ...values,
        __temperatureMeta: {
          alerts: temperatureAlerts,
          correctiveAction: normalizedCorrectiveAction || null,
          capturedAt: new Date().toISOString(),
        },
      },
      clientSubmissionId
    );

    if (mode === "submit" && temperatureAlerts.length > 0 && !normalizedCorrectiveAction) {
      if (!silent) {
        setNotification({
          title: "Corrective action required",
          message: "Please record corrective action details for out-of-spec temperatures before submitting.",
          tone: "warning",
        });
      }
      return false;
    }

    if (mode === "draft") {
      if (!isDraftPayloadDirty(payloadWithMeta as Record<string, unknown>, effectiveSchema)) {
        return true;
      }
      try {
        await writeLocalDraft(currentUserId, tenantSlug, templateId, payloadWithMeta, draftAuditId, { durable: true });
        setLastAutoSavedAt(Date.now());
        setDraftSaveError(false);
      } catch {
        setDraftSaveError(true);
        if (!silent) {
          setNotification({
            title: "Draft could not be saved",
            message: "This device could not store the draft. Keep this form open and try again.",
            tone: "error",
          });
        }
        return false;
      }
      if (!silent) {
        setNotification({
          title: "Draft saved",
          message: "Saved on this device.",
          tone: "success",
        });
      }
      return true;
    }

    // Local-first submit: always persist to the device outbox first so the UI stays snappy,
    // then flush to the server once navigation settles (background sync alone was too gated).
    const queuedOutboxItem = await dbEnqueueOutbox({
      tenantSlug,
      templateId,
      mode,
      auditId: draftAuditId ?? undefined,
      payload: payloadWithMeta as Record<string, unknown>,
    });

    if (!queuedOutboxItem) {
      if (!silent) {
        setNotification({
          title: "Submission failed",
          message: "Could not save this submission on the device. Please try again.",
          tone: "error",
        });
      }
      return false;
    }

    notifyAuditOutboxChanged();
    const pendingId = `pending:${queuedOutboxItem.id}`;
    writeAuditReportSnapshot(tenantSlug, pendingId, {
      title: effectiveSchema.title || "Form",
      status: "SUBMITTED",
      tenantName: tenantName || tenantSlug,
      templateId,
      payload: payloadWithMeta as Record<string, unknown>,
      schema: effectiveSchema,
    });
    addOfflineSubmittedForm({
      queueId: queuedOutboxItem.id,
      tenantSlug,
      templateId,
      templateTitle: effectiveSchema.title || "Form",
      payload: payloadWithMeta,
    });
    if (localDraftWriteTimerRef.current !== null) {
      window.clearTimeout(localDraftWriteTimerRef.current);
      localDraftWriteTimerRef.current = null;
    }
    const queuedAt = new Date().toISOString();
    upsertCachedAuditRow(currentUserId, tenantSlug, {
      id: pendingId,
      status: "SUBMITTED",
      templateId,
      createdAt: queuedAt,
      updatedAt: queuedAt,
      submittedAt: queuedAt,
      template: { title: effectiveSchema.title || "Form" },
      devicePending: true,
    });
    clearLocalDraft(currentUserId, tenantSlug, templateId, draftAuditId);
    setDraftAuditId(null);
    writeQueuedNotice(tenantSlug, "Submission saved on this device and will sync automatically.");
    if (!silent) {
      setNotification({
        title: "Submission saved",
        message: isAppOffline()
          ? "Saved on this device. It will sync when you are back online."
          : "Saved on this device. Syncing in the background.",
        tone: "success",
      });
    }
    pushTenantRoute(router, tenantSlug, "audits", {
      status: "SUBMITTED",
      notice: "queued-submit",
    });

    if (!isAppOffline()) {
      void (async () => {
        await waitForInteractiveNavClear(4500);
        if (isAppOffline()) return;
        try {
          await flushAuditSyncQueue(accessToken, undefined, currentUserId);
        } catch {
          // BackgroundSyncManager retries on the next online/focus/interval pass.
        }
      })();
    }

    return true;
  }

  async function onSubmit(values: FormValues) {
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    // Static template updates are durable and queued independently; never make a
    // form submission wait for a slow or unavailable template request.
    try {
      await persistStaticSeedRowsToTemplate(values, {
        allowLiveSchemaUpdate: true,
        queueOnly: true,
      });
      await persistAudit(values, "submit");
    } finally {
      submitInFlightRef.current = false;
    }
  }

  function onInvalidSubmit(errors: FieldErrors<FormValues>) {
    const labels = new Map<string, string>();
    const addFieldLabels = (field: { id: string; label: string }) => labels.set(field.id, field.label);
    for (const section of sections) {
      if (section.type === "fields") section.fields.forEach(addFieldLabels);
      else if (section.type === "grid") section.columns.forEach(addFieldLabels);
    }

    const invalidPaths: string[][] = [];
    const visit = (node: unknown, path: string[]) => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      const record = node as Record<string, unknown>;
      if (typeof record.message === "string") {
        invalidPaths.push(path);
        return;
      }
      for (const [key, value] of Object.entries(record)) {
        if (key === "ref" || key === "types") continue;
        visit(value, [...path, key]);
      }
    };
    visit(errors, []);

    const invalidLabels = [...new Set(invalidPaths
      .map((path) => [...path].reverse().find((part) => labels.has(part)))
      .filter((id): id is string => Boolean(id))
      .map((id) => labels.get(id)!))];
    const firstFieldId = invalidPaths
      .flatMap((path) => [...path].reverse())
      .find((part) => labels.has(part));
    if (firstFieldId) {
      window.setTimeout(() => {
        const firstInvalid = document.getElementById(firstFieldId);
        firstInvalid?.scrollIntoView({ behavior: "smooth", block: "center" });
        firstInvalid?.focus({ preventScroll: true });
      }, 0);
    }

    const visibleLabels = invalidLabels.slice(0, 4);
    const moreCount = invalidLabels.length - visibleLabels.length;
    setNotification({
      title: "Check required fields",
      message: visibleLabels.length
        ? `This form has ${invalidPaths.length} field${invalidPaths.length === 1 ? "" : "s"} to fix: ${visibleLabels.join(", ")}${moreCount > 0 ? `, and ${moreCount} more` : ""}.`
        : `This form has ${invalidPaths.length} field${invalidPaths.length === 1 ? "" : "s"} to fix. Review the highlighted fields and try again.`,
      tone: "warning",
    });
  }

  async function onSaveDraft() {
    setIsSavingDraft(true);
    if (localDraftWriteTimerRef.current !== null) {
      window.clearTimeout(localDraftWriteTimerRef.current);
      localDraftWriteTimerRef.current = null;
    }
    try {
      const values = form.getValues();
      await persistAudit(values, "draft");
    } finally {
      setIsSavingDraft(false);
    }
  }

  if (!formHydrated) {
    return (
      <div className="mx-auto flex w-full max-w-5xl items-center justify-center gap-2 rounded-xl border border-foreground/20 bg-background p-10 text-sm text-foreground/70 shadow-sm">
        <Loader2 className="h-5 w-5 animate-spin" />
        Loading form…
      </div>
    );
  }

  return (
    <form
      onSubmit={form.handleSubmit(onSubmit, onInvalidSubmit)}
      className="mx-auto flex w-full max-w-5xl flex-col gap-6 rounded-xl border border-foreground/20 bg-background p-4 shadow-sm sm:p-6"
    >
      {isLoadingDraft ? (
        <div className="flex items-center gap-2 rounded-md border border-foreground/20 bg-foreground/[0.03] px-3 py-2 text-sm text-foreground/70">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading saved draft...
        </div>
      ) : null}

      {tenantName ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md border border-foreground/20 bg-background">
              {tenantLogoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={tenantLogoUrl}
                  alt={`${tenantName} logo`}
                  className="h-8 w-8 object-contain"
                />
              ) : (
                <span className="text-sm font-semibold">{tenantName[0] ?? ""}</span>
              )}
            </div>
            <div className="flex flex-col leading-tight">
              <div className="text-sm font-semibold">{tenantName}</div>
            </div>
          </div>

          <div className="text-center">
            <div className="text-xl font-semibold tracking-tight">{schema.title}</div>
            {activeStaffName ? (
              <div className="mt-1 text-xs text-foreground/70">Staff: {activeStaffName}</div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="sticky top-2 z-30 -mx-2 rounded-xl border border-foreground/15 bg-background/95 p-2 shadow-sm backdrop-blur">
        <div className="flex items-center gap-2">
          <div className="mr-auto hidden min-w-0 text-xs text-foreground/60 sm:block">
            {draftSaveError
              ? "Draft could not be saved"
              : isSavingDraft || isAutoSaving
              ? "Saving draft..."
              : lastTemplateSeedSavedAt
              ? `Prepared text saved ${new Date(lastTemplateSeedSavedAt).toLocaleTimeString()}`
              : lastAutoSavedAt
                ? `Draft saved ${new Date(lastAutoSavedAt).toLocaleTimeString()}`
                : "Draft saves on this device"}
          </div>
          <button
            type="button"
            onClick={onSaveDraft}
            className="h-11 min-w-0 flex-1 rounded-md border border-foreground/20 bg-background px-3 text-sm text-foreground disabled:opacity-50 sm:h-10 sm:flex-none sm:px-4"
            disabled={isSavingDraft || form.formState.isSubmitting}
          >
            {isSavingDraft ? "Saving..." : "Save draft"}
          </button>
          <button
            type="submit"
            className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-md bg-foreground px-3 text-sm text-background disabled:opacity-50 sm:h-10 sm:flex-none sm:px-4"
            disabled={isSavingDraft || form.formState.isSubmitting}
          >
            {form.formState.isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {form.formState.isSubmitting ? "Submitting..." : "Submit form"}
          </button>
        </div>
        {draftSaveError ? <p className="mt-1 text-xs text-red-700 sm:hidden">Draft could not be saved on this device.</p> : null}
      </div>

      {visibleSections.map((section, idx) => {
        if (section.type === "fields") {
          return (
            <div
              key={`fields-${idx}`}
              className={`flex flex-col rounded-lg border border-foreground/15 bg-background ${styleTokens.section}`}
            >
              {section.title ? (
                section.title.trim().toLowerCase() !== "fields" && section.title.trim().toLowerCase() !== "metadata header" ? (
                  <div className="flex items-center justify-between gap-3 border-b border-foreground/10 pb-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-foreground/70">
                      {section.title}
                    </div>
                  </div>
                ) : null
              ) : null}
              <div className={sectionFieldsGridClass(section.columns)}>
                {section.fields.map((field) => (
                  <div key={field.id} className={fieldCardShellClass(field, formStyle)}>
                    <Field
                      field={field}
                      control={form.control}
                      register={form.register}
                      errors={form.formState.errors}
                      dense
                    />
                  </div>
                ))}
              </div>
            </div>
          );
        }

        if (section.type === "grid") {
          const key = section.id || "form_data";
          return (
            <GridField
              key={`grid-${key}-${idx}`}
              grid={section}
              formStyle={formStyle}
              name={key}
              control={form.control}
              register={form.register}
              errors={form.formState.errors}
              setValue={form.setValue}
              watch={form.watch}
            />
          );
        }

        return null;
      })}

      <TemperatureAlertsPanel
        control={form.control}
        schema={effectiveSchema}
        correctiveAction={correctiveAction}
        onCorrectiveActionChange={setCorrectiveAction}
      />

      <NotificationModal
        open={Boolean(notification)}
        title={notification?.title || ""}
        message={notification?.message || ""}
        tone={notification?.tone || "default"}
        onClose={() => setNotification(null)}
      />
    </form>
  );
}

/**
 * Isolated watcher — temperature UI can re-render without rebuilding the full form/grid
 * on every keystroke in static columns.
 */
function TemperatureAlertsPanel({
  control,
  schema,
  correctiveAction,
  onCorrectiveActionChange,
}: {
  control: Control<FormValues>;
  schema: FormSchemaV1;
  correctiveAction: string;
  onCorrectiveActionChange: (value: string) => void;
}) {
  const watchedValues = useWatch({ control }) as FormValues;
  const temperatureAlerts = useMemo(
    () => collectTemperatureAlerts(schema, (watchedValues || {}) as Record<string, unknown>),
    [schema, watchedValues]
  );

  if (!temperatureAlerts.length) return null;

  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3">
      <div className="text-sm font-semibold text-amber-900">Out-of-spec temperature alert</div>
      <ul className="mt-2 space-y-1 text-xs text-amber-900">
        {temperatureAlerts.slice(0, 6).map((alert: TemperatureAlert) => (
          <li key={alert.key}>
            {alert.label}: {alert.value}
            {alert.unit ? ` ${alert.unit === "F" ? "°F" : "°C"}` : ""}
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <label className="mb-1 block text-xs font-medium text-amber-900">Corrective action</label>
        <textarea
          className="min-h-24 w-full rounded-md border border-amber-300 bg-background p-2 text-sm"
          placeholder="Describe the corrective action taken"
          value={correctiveAction}
          onChange={(e) => onCorrectiveActionChange(e.target.value)}
        />
      </div>
    </div>
  );
}

function Field({
  field,
  control,
  register,
  errors,
  dense = false,
}: {
  field: FieldDef;
  control: Control<FormValues>;
  register: UseFormRegister<FormValues>;
  errors: FieldErrors<FormValues>;
  dense?: boolean;
}) {
  const errorMessage = errors?.[field.id]?.message as string | undefined;
  const lineInputClass = dense
    ? "h-8 w-full border-0 border-b border-foreground/25 bg-transparent px-0.5 text-sm outline-none focus:border-foreground/60"
    : "h-10 w-full border-0 border-b border-foreground/25 bg-transparent px-1 text-sm outline-none focus:border-foreground/60";
  const lineSelectClass = lineInputClass;
  const lineTextareaClass = dense
    ? "min-h-16 w-full resize-y border-0 border-b border-foreground/25 bg-transparent px-0.5 py-1.5 text-sm outline-none focus:border-foreground/60"
    : "min-h-20 w-full resize-y border-0 border-b border-foreground/25 bg-transparent px-1 py-2 text-sm outline-none focus:border-foreground/60";
  const stackClass = dense ? "flex flex-col gap-0.5" : "flex flex-col gap-2";
  const labelClass = dense
    ? "text-[11px] font-semibold uppercase tracking-wide text-foreground/55"
    : "text-sm font-medium";

  if (field.type === "display") {
    const displayField = field as DisplayField;
    const variant = displayField.variant || "body";
    const compactMeta = isCompactDisplayField(field);
    return (
      <div
        className={
          (compactMeta
            ? "px-0.5 py-0.5 whitespace-pre-wrap "
            : "rounded-md border border-foreground/10 bg-foreground/[0.02] px-2 py-1.5 whitespace-pre-wrap ") +
          displayAlignClass(displayField.textAlign) +
          " " +
          displayVariantClass(variant)
        }
        role="note"
      >
        {displayFieldText(displayField)}
      </div>
    );
  }

  if (field.type === "text") {
    return (
      <div className={stackClass}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        {field.multiline ? (
          <textarea
            id={field.id}
            className={lineTextareaClass}
            placeholder={(field as any).placeholder || undefined}
            {...register(field.id)}
          />
        ) : (
          <input
            id={field.id}
            className={lineInputClass}
            placeholder={(field as any).placeholder || undefined}
            {...register(field.id)}
          />
        )}
        {field.helpText && !dense ? (
          <p className="text-sm text-foreground/70">{field.helpText}</p>
        ) : null}
        {errorMessage ? (
          <p className="text-xs text-red-700">{errorMessage}</p>
        ) : null}
      </div>
    );
  }

  if (field.type === "date") {
    return (
      <div className={stackClass}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        <input
          id={field.id}
          type="date"
          className={lineInputClass}
          placeholder={(field as any).placeholder || undefined}
          {...register(field.id)}
        />
        {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
      </div>
    );
  }

  if (field.type === "number") {
    return (
      <div className={stackClass}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        <input
          id={field.id}
          type="number"
          inputMode="decimal"
          step={typeof (field as any).step === "number" ? String((field as any).step) : "any"}
          className={lineInputClass}
          placeholder={(field as any).placeholder || undefined}
          {...register(field.id)}
        />
        {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
      </div>
    );
  }

  if (field.type === "temp") {
    return <TempFieldInput field={field} control={control} errors={errors} dense={dense} />;
  }

  if (field.type === "photo") {
    return <PhotoFieldInput field={field} control={control} errors={errors} />;
  }

  if (field.type === "signature") {
    return <SignatureFieldInput field={field} control={control} errors={errors} />;
  }

  if (field.type === "checkbox") {
    return (
      <div className={dense ? "flex items-center gap-2" : "flex flex-col gap-2"}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        <input
          id={field.id}
          type="checkbox"
          className={dense ? "h-5 w-5 accent-foreground" : "h-6 w-6 accent-foreground"}
          {...register(field.id)}
        />
        {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
      </div>
    );
  }

  if (field.type === "yesno") {
    return (
      <div className={stackClass}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        <select id={field.id} className={lineSelectClass} {...register(field.id)}>
          <option value="">Select…</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
        {field.helpText && !dense ? <p className="text-sm text-foreground/70">{field.helpText}</p> : null}
        {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
      </div>
    );
  }

  if (field.type === "time") {
    return (
      <div className={stackClass}>
        <label className={labelClass} htmlFor={field.id}>
          {field.label}
          {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
        </label>
        <input id={field.id} type="time" className={lineInputClass} {...register(field.id)} />
        {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
      </div>
    );
  }

  if (field.type === "dynamic-table") {
    return <DynamicTableInput field={field} control={control} errors={errors} />;
  }

  return null;
}

function TempFieldInput({
  field,
  control,
  errors,
  dense = false,
}: {
  field: TempField;
  control: Control<FormValues>;
  errors: FieldErrors<FormValues>;
  dense?: boolean;
}) {
  const errorMessage = errors?.[field.id]?.message as string | undefined;
  const lineTempClass = dense
    ? "h-8 w-full border-0 border-b px-0.5 bg-transparent outline-none text-sm"
    : "h-10 w-full border-0 border-b px-1 bg-transparent outline-none";

  return (
    <div className={dense ? "flex flex-col gap-0.5" : "flex flex-col gap-2"}>
      <label
        className={
          dense
            ? "text-[11px] font-semibold uppercase tracking-wide text-foreground/55"
            : "text-sm font-medium"
        }
        htmlFor={field.id}
      >
        {field.label}
        {field.required ? <span className="ml-1 text-foreground/70">*</span> : null}
      </label>
      <Controller
        control={control}
        name={field.id as never}
        render={({ field: rhfField }) => {
          const value = rhfField.value;
          const numeric = typeof value === "number" ? value : Number(value);
          const isAlertAbove =
            typeof field.alertAbove === "number" &&
            Number.isFinite(numeric) &&
            numeric > field.alertAbove;
          const isAlertBelow =
            typeof field.alertBelow === "number" &&
            Number.isFinite(numeric) &&
            numeric < field.alertBelow;

          const alert = isAlertAbove || isAlertBelow;

          return (
            <input
              id={field.id}
              inputMode="decimal"
              className={
                lineTempClass + " " + (alert ? "border-red-700" : "border-foreground/25")
              }
              value={typeof value === "number" ? String(value) : String(value ?? "")}
              onChange={(e) => rhfField.onChange(e.target.value)}
            />
          );
        }}
      />
      {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
    </div>
  );
}

function SignatureFieldInput({
  field,
  control,
  errors,
}: {
  field: { id: string; label: string; required?: boolean };
  control: Control<FormValues>;
  errors: FieldErrors<FormValues>;
}) {
  const errorMessage = errors?.[field.id]?.message as string | undefined;
  const sigRef = useRef<SignatureCanvas | null>(null);
  const hydratedValueRef = useRef<string | null>(null);
  const [SignatureCanvasInput, setSignatureCanvasInput] = useState<React.ComponentType<any> | null>(null);
  const currentValue = useWatch({ control, name: field.id as never }) as unknown;
  const savedDataUrl =
    typeof currentValue === "string" && currentValue.startsWith("data:image") ? currentValue : "";

  useEffect(() => {
    let alive = true;
    import("react-signature-canvas")
      .then((mod) => {
        if (!alive) return;
        setSignatureCanvasInput(() => mod.default as unknown as React.ComponentType<any>);
      })
      .catch(() => {
        if (!alive) return;
        setSignatureCanvasInput(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!savedDataUrl) return;
    let frame = 0;
    const restoreSavedSignature = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const canvas = sigRef.current;
        if (!canvas) return;
        try {
          if (typeof canvas.isEmpty === "function" && !canvas.isEmpty()) {
            hydratedValueRef.current = savedDataUrl;
            return;
          }
          canvas.fromDataURL(savedDataUrl);
          hydratedValueRef.current = savedDataUrl;
        } catch {
          // Ignore malformed data URLs and keep canvas editable.
        }
      });
    };

    restoreSavedSignature();
    // SignaturePad clears its bitmap when the browser resizes the canvas. On
    // mobile, opening the keyboard while focusing another field can trigger it.
    window.addEventListener("resize", restoreSavedSignature);
    window.visualViewport?.addEventListener("resize", restoreSavedSignature);

    return () => {
      window.removeEventListener("resize", restoreSavedSignature);
      window.visualViewport?.removeEventListener("resize", restoreSavedSignature);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [savedDataUrl, SignatureCanvasInput]);

  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-medium leading-tight text-foreground/80">{field.label}</label>
      <Controller
        control={control}
        name={field.id as never}
        render={({ field: rhfField }) => (
          <div className="signature-pad-outer rounded-md border border-foreground/20 bg-background p-1.5">
            {SignatureCanvasInput ? (
              <SignatureCanvasInput
                ref={(ref: SignatureCanvas | null) => {
                  sigRef.current = ref;
                  if (!ref || !savedDataUrl) return;
                  window.requestAnimationFrame(() => {
                    try {
                      if (typeof ref.isEmpty === "function" && !ref.isEmpty()) return;
                      ref.fromDataURL(savedDataUrl);
                      hydratedValueRef.current = savedDataUrl;
                    } catch {
                      // Ignore malformed data URLs and keep canvas editable.
                    }
                  });
                }}
                {...SIGNATURE_CANVAS_PEN}
                canvasProps={{
                  className: "signature-pad-canvas h-12 w-full max-w-[10rem]",
                  style: { touchAction: "none" },
                }}
                onBeginStroke={() => {
                  window?.document?.body?.setAttribute?.("data-signing", "true");
                }}
                onEnd={() => {
                  const dataUrl = sigRef.current?.toDataURL("image/png") ?? "";
                  window?.document?.body?.removeAttribute?.("data-signing");
                  if (!dataUrl) return;
                  hydratedValueRef.current = dataUrl;
                  rhfField.onChange(dataUrl, { shouldDirty: true, shouldTouch: true });
                }}
              />
            ) : (
              <div className="h-12 w-full max-w-[10rem] animate-pulse rounded bg-foreground/5" />
            )}
            <div className="mt-1 flex gap-1.5">
              <button
                type="button"
                className="h-7 rounded-md border border-foreground/20 px-2 text-[11px] leading-none text-foreground/80"
                onClick={() => {
                  sigRef.current?.clear();
                  hydratedValueRef.current = null;
                  rhfField.onChange("", { shouldDirty: true, shouldTouch: true });
                }}
              >
                Clear
              </button>
            </div>
          </div>
        )}
      />
      {errorMessage ? <p className="text-xs text-red-700">{errorMessage}</p> : null}
    </div>
  );
}

function DynamicTableInput({
  field,
  control,
  errors,
}: {
  field: DynamicTableField;
  control: Control<FormValues>;
  errors: FieldErrors<FormValues>;
}) {
  const errorMessage = errors?.[field.id]?.message as string | undefined;
  const { fields, append, remove } = useFieldArray({
    control,
    name: field.id as never,
  });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4">
        <label className="text-sm font-medium">{field.label}</label>
        <button
          type="button"
          className="h-10 rounded-md border border-foreground/20 px-3"
          disabled={fields.length >= MAX_GRID_ROWS}
          onClick={() => {
            if (fields.length < MAX_GRID_ROWS) append({});
          }}
        >
          Add row
        </button>
      </div>

      <div className="overflow-x-auto rounded-md border border-foreground/20">
        <table className="min-w-full text-sm">
          <thead className="bg-foreground/5">
            <tr>
              {field.columns.map((c) => (
                <th
                  key={c.id}
                  className="whitespace-normal break-words px-3 py-2 text-left font-medium leading-tight [overflow-wrap:anywhere]"
                >
                  {c.label}
                </th>
              ))}
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {fields.length === 0 ? (
              <tr>
                <td
                  className="px-3 py-6 text-foreground/70"
                  colSpan={field.columns.length + 1}
                >
                  No rows yet
                </td>
              </tr>
            ) : null}

            {fields.map((row, rowIndex) => (
              <tr key={row.id} className="border-t border-foreground/10">
                {field.columns.map((c) => (
                  <td key={c.id} className="px-3 py-2">
                    <Controller
                      control={control}
                      name={`${field.id}.${rowIndex}.${c.id}` as never}
                      render={({ field: rhfField }) => (
                        <input
                          className="h-10 w-full rounded-md border border-foreground/20 bg-background px-2"
                          value={String(rhfField.value ?? "")}
                          onChange={(e) => rhfField.onChange(e.target.value)}
                        />
                      )}
                    />
                  </td>
                ))}
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    className="h-10 rounded-md border border-foreground/20 px-3"
                    onClick={() => remove(rowIndex)}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {errorMessage ? <p className="text-sm text-red-700">{errorMessage}</p> : null}
    </div>
  );
}

function PhotoFieldInput({
  field,
  control,
  errors,
}: {
  field: { id: string; label: string; required?: boolean };
  control: Control<FormValues>;
  errors: FieldErrors<FormValues>;
}) {
  const errorMessage = errors?.[field.id]?.message as string | undefined;
  const value = useWatch({ control, name: field.id as never }) as unknown;
  const photos = normalizePhotoValue(value);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [compressingPhoto, setCompressingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState("");

  useEffect(() => {
    if (!previewSrc) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewSrc(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewSrc]);

  return (
    <div className="flex flex-col gap-2">
      <label className="text-sm font-medium" htmlFor={field.id}>
        {field.label}
        {field.required ? <span className="ml-1">*</span> : null}
      </label>
      <Controller
        control={control}
        name={field.id as never}
        render={({ field: rhfField }) => (
          <>
            <input
              id={field.id}
              type="file"
              accept="image/*"
              capture="environment"
              disabled={compressingPhoto}
              className="h-12 rounded-md border border-foreground/20 bg-background px-3 py-2"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.currentTarget.value = "";
                if (!file) return;
                setCompressingPhoto(true);
                setPhotoError("");
                try {
                  const next = await compressPhotoEvidence(file);
                  const current = normalizePhotoValue(rhfField.value);
                  rhfField.onChange([...current, next]);
                } catch (error) {
                  setPhotoError(error instanceof Error ? error.message : "This photo could not be prepared.");
                } finally {
                  setCompressingPhoto(false);
                }
              }}
            />
            {compressingPhoto ? <p className="text-xs text-foreground/60">Preparing photo…</p> : null}
            {photoError ? <p className="text-xs text-red-700" role="status">{photoError}</p> : null}
            {photos.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {photos.map((photo, index) => (
                  <button
                    key={`${field.id}_${index}`}
                    type="button"
                    onClick={() => setPreviewSrc(photo)}
                    className="relative block w-16 overflow-hidden rounded-md border border-foreground/20"
                    title="Click to view full image"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photo} alt={`${field.label} ${index + 1}`} className="h-14 w-16 object-cover" />
                  </button>
                ))}
              </div>
            ) : null}
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                disabled={compressingPhoto}
                className="h-8 rounded-md border border-foreground/20 px-2 text-xs"
                onClick={() => rhfField.onChange([])}
              >
                Clear photos
              </button>
            </div>

            {previewSrc ? (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
                onClick={() => setPreviewSrc(null)}
                role="dialog"
                aria-modal="true"
              >
                <div className="relative max-h-[90vh] w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="absolute right-2 top-2 z-10 rounded-md bg-black/70 px-2 py-1 text-xs text-white"
                    onClick={() => setPreviewSrc(null)}
                  >
                    Close
                  </button>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={previewSrc} alt={`${field.label} preview`} className="max-h-[90vh] w-full rounded-md object-contain" />
                </div>
              </div>
            ) : null}
          </>
        )}
      />
      {errorMessage ? <p className="text-sm text-red-700">{errorMessage}</p> : null}
    </div>
  );
}
