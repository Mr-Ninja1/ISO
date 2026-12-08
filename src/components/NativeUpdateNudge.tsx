"use client";

import { useEffect, useState } from "react";
import { NotificationModal } from "@/components/NotificationModal";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";
import { getInstalledNativeBuild } from "@/lib/capacitor/liveUpdateClient";
import { apiUrl } from "@/lib/client/apiBase";

/**
 * Sideloaded Capacitor builds: compare embedded build number to platform_settings.min_native_build.
 * Bump NEXT_PUBLIC_NATIVE_BUILD when you ship a new APK users must install.
 */
export function NativeUpdateNudge() {
  const [open, setOpen] = useState(false);
  const [minRequired, setMinRequired] = useState<number | null>(null);
  const [currentBuild, setCurrentBuild] = useState(0);

  useEffect(() => {
    if (!isCapacitorNativeApp()) return;
    if (!currentBuild) return;

    let cancelled = false;

    async function check() {
      try {
        const installedBuild = await getInstalledNativeBuild();
        if (cancelled) return;
        setCurrentBuild(installedBuild);
        if (!installedBuild) return;
        const res = await fetch(apiUrl("/api/platform/client-config"), { cache: "no-store" });
        const json = (await res.json().catch(() => ({}))) as { minNativeBuild?: number | null };
        if (cancelled) return;
        const min = typeof json.minNativeBuild === "number" && Number.isFinite(json.minNativeBuild) ? json.minNativeBuild : null;
        if (min == null || min <= installedBuild) return;

        try {
          if (localStorage.getItem(`iso-native-build-dismissed:v1:${min}`) === "1") return;
        } catch {
          // ignore
        }

        setMinRequired(min);
        setOpen(true);
      } catch {
        // ignore
      }
    }

    void check();
    const t = window.setInterval(check, 6 * 60 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, []);

  if (!currentBuild) return null;

  function dismissPersisted() {
    if (minRequired != null) {
      try {
        localStorage.setItem(`iso-native-build-dismissed:v1:${minRequired}`, "1");
      } catch {
        // ignore
      }
    }
    setOpen(false);
  }

  return (
    <NotificationModal
      open={open}
      title="App update required"
      message="This device is running an older native build. Install the latest APK from your administrator to continue receiving fixes and compatibility updates."
      actionLabel="Got it"
      cancelLabel="Remind me later"
      onClose={() => setOpen(false)}
      onCancel={() => setOpen(false)}
      onAction={dismissPersisted}
    />
  );
}
