"use client";

import { Mail, MessageCircle } from "lucide-react";
import { buildGeneralSupportMailto, getSupportEmail } from "@/lib/supportContact";

const WHATSAPP_URL = "https://wa.me/260768834035";

export function SupportContactOptions({ className = "" }: { className?: string }) {
  return (
    <div className={`flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm ${className}`}>
      <span className="w-full text-center text-xs text-slate-500">Need help? Contact support</span>
      <a
        href={WHATSAPP_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-10 items-center gap-2 font-medium text-[var(--hse-teal)] hover:underline"
        aria-label="Contact ISO Grid support on WhatsApp"
      >
        <MessageCircle className="h-4 w-4" aria-hidden="true" />
        WhatsApp +260 768 834 035
      </a>
      <a
        href={buildGeneralSupportMailto({ subject: "ISO Grid sign-in support" })}
        className="inline-flex min-h-10 items-center gap-2 font-medium text-[var(--hse-teal)] hover:underline"
        aria-label="Email ISO Grid support at sikalumbit30@gmail.com"
      >
        <Mail className="h-4 w-4" aria-hidden="true" />
        {getSupportEmail()}
      </a>
    </div>
  );
}
