import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";
import { App } from "@capacitor/app";

/** OTA manifest hosted at platform_settings.live_update_bundle_url (HTTPS JSON). */
export type OtaManifest = {
  bundleId: string;
  version?: string;
  channel?: string;
  minNativeBuild?: number;
  bundleUrl: string;
  publishedAt?: string;
  releaseNotes?: string;
};

/** @deprecated Use OTA_ACTIVATED_BUNDLE_KEY — kept for migration reads only. */
export const OTA_BUNDLE_STORAGE_KEY = "iso-ota-bundle-applied:v1";
export const OTA_ACTIVATED_BUNDLE_KEY = "iso-ota-bundle-activated:v1";
export const OTA_PENDING_BUNDLE_KEY = "iso-ota-bundle-pending:v1";
const OTA_ROLLED_BACK_BUNDLES_KEY = "iso-ota-bundles-rolled-back:v1";
export const OTA_CHANNEL_ENV = process.env.NEXT_PUBLIC_OTA_CHANNEL?.trim() || "production";

/** Baked into the APK at build time (see tools/capacitor-build.mjs). */
export function readEmbeddedWebBundleId(): string | null {
  const raw = process.env.NEXT_PUBLIC_WEB_BUNDLE_ID?.trim();
  return raw || null;
}

export function isEmbeddedBundleNewerThanManifest(manifest: OtaManifest): boolean {
  const embedded = readEmbeddedWebBundleId();
  if (!embedded || !manifest.publishedAt) return false;
  const embeddedTime = Date.parse(embedded);
  const publishedTime = Date.parse(manifest.publishedAt);
  if (!Number.isFinite(embeddedTime) || !Number.isFinite(publishedTime)) return false;
  return embeddedTime >= publishedTime;
}

export function resolveActiveBundleId(
  activatedBundleId: string | null,
  pluginCurrentBundleId?: string | null,
): string | null {
  return activatedBundleId || pluginCurrentBundleId || readEmbeddedWebBundleId();
}

export type OtaPendingBundle = {
  bundleId: string;
  releaseNotes?: string;
  downloadedAt: string;
};

export type OtaManifestDecision =
  | { action: "skip"; reason: "already_activated" | "channel_mismatch" | "native_build_too_old" }
  | { action: "prompt_restart"; pending: OtaPendingBundle }
  | { action: "download" };

let storageMigrated = false;

function migrateLegacyOtaStorage() {
  if (storageMigrated || typeof localStorage === "undefined") return;
  storageMigrated = true;
  try {
    const legacy = localStorage.getItem(OTA_BUNDLE_STORAGE_KEY);
    const activated = localStorage.getItem(OTA_ACTIVATED_BUNDLE_KEY);
    if (legacy && !activated) {
      localStorage.setItem(OTA_ACTIVATED_BUNDLE_KEY, legacy);
    }
  } catch {
    // ignore
  }
}

export function parseNativeBuild(): number {
  if (typeof window !== "undefined" && !isCapacitorNativeApp()) return 0;
  const raw = process.env.NEXT_PUBLIC_NATIVE_BUILD;
  if (!raw) return 0;
  const n = parseInt(String(raw).replace(/\D/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/** Prefer the installed APK's actual versionCode over the JS build-time fallback.
 * OTA bundles are compiled separately and cannot reliably know which APK runs them.
 */
export async function getInstalledNativeBuild(): Promise<number> {
  if (typeof window === "undefined" || !isCapacitorNativeApp()) return parseNativeBuild();
  try {
    const info = await App.getInfo();
    const actualBuild = Number.parseInt(String(info.build || "").replace(/\D/g, ""), 10);
    if (Number.isFinite(actualBuild) && actualBuild > 0) return actualBuild;
  } catch {
    // Fall back to the native build baked into the embedded web assets.
  }
  return parseNativeBuild();
}

export function readActivatedBundleId(): string | null {
  migrateLegacyOtaStorage();
  try {
    return localStorage.getItem(OTA_ACTIVATED_BUNDLE_KEY);
  } catch {
    return null;
  }
}

/** @deprecated Prefer readActivatedBundleId */
export function readAppliedBundleId(): string | null {
  return readActivatedBundleId();
}

export function writeActivatedBundleId(bundleId: string) {
  migrateLegacyOtaStorage();
  try {
    localStorage.setItem(OTA_ACTIVATED_BUNDLE_KEY, bundleId);
    localStorage.removeItem(OTA_BUNDLE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function clearActivatedBundleId() {
  try {
    localStorage.removeItem(OTA_ACTIVATED_BUNDLE_KEY);
    localStorage.removeItem(OTA_BUNDLE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function readRolledBackOtaBundleIds(): string[] {
  try {
    const raw = localStorage.getItem(OTA_ROLLED_BACK_BUNDLES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function isRolledBackOtaBundle(bundleId: string): boolean {
  return readRolledBackOtaBundleIds().includes(bundleId);
}

export function recordRolledBackOtaBundle(bundleId: string) {
  if (!bundleId) return;
  try {
    const ids = readRolledBackOtaBundleIds().filter((id) => id !== bundleId);
    localStorage.setItem(OTA_ROLLED_BACK_BUNDLES_KEY, JSON.stringify([...ids, bundleId].slice(-100)));
  } catch {
    // ignore
  }
}

/** @deprecated Prefer writeActivatedBundleId */
export function writeAppliedBundleId(bundleId: string) {
  writeActivatedBundleId(bundleId);
}

export function readPendingOtaBundle(): OtaPendingBundle | null {
  migrateLegacyOtaStorage();
  try {
    const raw = localStorage.getItem(OTA_PENDING_BUNDLE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OtaPendingBundle;
    if (!parsed?.bundleId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writePendingOtaBundle(pending: OtaPendingBundle) {
  migrateLegacyOtaStorage();
  try {
    localStorage.setItem(OTA_PENDING_BUNDLE_KEY, JSON.stringify(pending));
  } catch {
    // ignore
  }
}

export function clearPendingOtaBundle() {
  try {
    localStorage.removeItem(OTA_PENDING_BUNDLE_KEY);
  } catch {
    // ignore
  }
}

export function parseOtaManifest(raw: unknown): OtaManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const bundleId = String(row.bundleId || row.version || "").trim();
  const bundleUrl = String(row.bundleUrl || row.url || "").trim();
  if (!bundleId || !bundleUrl) return null;

  const minNativeBuild =
    typeof row.minNativeBuild === "number" && Number.isFinite(row.minNativeBuild)
      ? row.minNativeBuild
      : undefined;

  return {
    bundleId,
    version: typeof row.version === "string" ? row.version : bundleId,
    channel: typeof row.channel === "string" ? row.channel : undefined,
    minNativeBuild,
    bundleUrl,
    publishedAt: typeof row.publishedAt === "string" ? row.publishedAt : undefined,
    releaseNotes: typeof row.releaseNotes === "string" ? row.releaseNotes : undefined,
  };
}

export function evaluateOtaManifest(args: {
  manifest: OtaManifest;
  configuredChannel: string | null;
  currentNativeBuild: number;
  activatedBundleId: string | null;
  pendingBundle: OtaPendingBundle | null;
}): OtaManifestDecision {
  const { manifest, configuredChannel, currentNativeBuild, activatedBundleId, pendingBundle } = args;

  if (manifest.minNativeBuild != null && currentNativeBuild > 0 && currentNativeBuild < manifest.minNativeBuild) {
    return { action: "skip", reason: "native_build_too_old" };
  }

  const channel = (configuredChannel || OTA_CHANNEL_ENV || "production").trim();
  if (manifest.channel && manifest.channel !== channel) {
    return { action: "skip", reason: "channel_mismatch" };
  }

  if (isEmbeddedBundleNewerThanManifest(manifest)) {
    return { action: "skip", reason: "already_activated" };
  }

  if (activatedBundleId === manifest.bundleId) {
    return { action: "skip", reason: "already_activated" };
  }

  if (pendingBundle?.bundleId === manifest.bundleId) {
    return { action: "prompt_restart", pending: pendingBundle };
  }

  return { action: "download" };
}

/** @deprecated Prefer evaluateOtaManifest */
export function shouldApplyOtaManifest(args: {
  manifest: OtaManifest;
  configuredChannel: string | null;
  currentNativeBuild: number;
  appliedBundleId: string | null;
}) {
  const decision = evaluateOtaManifest({
    manifest: args.manifest,
    configuredChannel: args.configuredChannel,
    currentNativeBuild: args.currentNativeBuild,
    activatedBundleId: args.appliedBundleId,
    pendingBundle: null,
  });
  if (decision.action === "download") return { apply: true as const };
  if (decision.action === "skip") return { apply: false as const, reason: decision.reason };
  return { apply: false as const, reason: "already_activated" as const };
}
