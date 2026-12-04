"use client";

import { Mail, MessageCircle } from "lucide-react";
import { buildGeneralSupportMailto, getSupportEmail } from "@/lib/supportContact";

const WHATSAPP_URL = "https://wa.me/260768834035";

export function SupportContactOptions({ className = "" }: { className?: string }) {
  return (
    <div className={`text-sm ${className}`}>
      <p className="text-center text-xs text-slate-500">Need help? Contact support</p>
      <div className="mt-2 flex flex-col items-center gap-1">
        <a
          href={WHATSAPP_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-9 max-w-full items-center justify-center gap-2 rounded-lg px-2 text-center text-[13px] font-medium text-[var(--hse-teal)] hover:bg-emerald-50 hover:underline"
          aria-label="Contact ISO Grid support on WhatsApp"
        >
          <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          WhatsApp +260 768 834 035
        </a>
        <a
          href={buildGeneralSupportMailto({ subject: "ISO Grid sign-in support" })}
          className="inline-flex min-h-9 max-w-full items-center justify-center gap-2 rounded-lg px-2 text-center text-[13px] font-medium text-[var(--hse-teal)] hover:bg-emerald-50 hover:underline"
          aria-label="Email ISO Grid support at sikalumbit30@gmail.com"
        >
          <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="break-all">{getSupportEmail()}</span>
        </a>
      </div>
    </div>
  );
}
