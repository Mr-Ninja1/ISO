import type { Metadata } from "next";
import Link from "next/link";
import { getSupportEmail } from "@/lib/supportContact";

export const metadata: Metadata = {
  title: "Privacy Policy | ISO Grid",
  description: "How ISO Grid collects, uses, stores, and shares information.",
};

const updated = "December 4, 2026";

export default function PrivacyPolicyPage() {
  const supportEmail = getSupportEmail();

  return (
    <main className="min-h-dvh bg-[#f5f7f5] px-5 py-10 text-[#142522] sm:py-16">
      <article className="mx-auto max-w-3xl rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <Link href="/" className="text-sm font-semibold text-emerald-900 hover:underline">ISO Grid</Link>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight sm:text-4xl">Privacy Policy</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated: {updated}</p>
        <p className="mt-6 leading-7 text-slate-700">
          This policy explains how ISO Grid handles information when you visit isopro.me or use the ISO Grid web and mobile services. It applies to account holders and people whose information is entered into a workspace or form by an account holder.
        </p>

        <div className="mt-8 space-y-7 text-sm leading-7 text-slate-700">
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Information we handle</h2>
            <ul className="mt-2 list-disc space-y-2 pl-5">
              <li><strong>Account and sign-in information:</strong> email address, account identifier, and, when provided by Google, your name and basic profile information. ISO Grid uses this to authenticate you, create or access your account, and show your account identity. When you choose Google sign-in, authentication is handled by Supabase Auth and Google. ISO Grid does not receive your Google password.</li>
              <li><strong>Workspace information:</strong> brand or organization details, staff names and roles, form templates, settings, audit answers, corrective actions, and evidence you choose to submit, such as photos or signatures.</li>
              <li><strong>Support and technical information:</strong> information you include in support requests and basic request/device information needed to operate, secure, and troubleshoot the service.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">How we use Google data</h2>
            <p className="mt-2">For Google sign-in, ISO Grid requests the basic identity information needed to authenticate your account, such as your email address and profile name. We use it only for sign-in, account identification, and the features described in this policy. We do not sell information obtained through Google sign-in or the optional Drive integration, or use it for advertising or general-purpose AI model training.</p>
            <p className="mt-2">Google sign-in does not grant ISO Grid access to your Gmail, Google Drive files, contacts, or calendar. If you separately choose the optional Google Drive archive integration in workspace settings, Google asks you to authorize that integration separately. It uses the limited Drive file access needed to create and manage ISO Grid archive files, and stores the connection token securely for that function. You can disconnect the integration in settings; files already archived in your Drive remain subject to your Google account controls.</p>
            <p className="mt-2">We do not transfer or disclose Google user data to third parties except to the service providers that operate authentication and the requested feature, as described here, or when required by law. We do not use Google user data for purposes unrelated to providing or improving ISO Grid’s user-facing features.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">AI features</h2>
            <p className="mt-2">When you ask ISO Grid to generate or refine a form, the prompt and any document or image you attach for that request are sent to Google Gemini to produce the requested result. Do not include information in an AI prompt or attachment unless you are permitted to share it for processing. Google sign-in data is not sent as AI input. AI-generated content may be incomplete or inaccurate; review it before using it for operational or compliance decisions.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">Service providers and sharing</h2>
            <p className="mt-2">We use service providers to operate ISO Grid, including Supabase for authentication and database/storage services, Microsoft Azure for application hosting, Google for sign-in and requested AI processing, and Firebase Cloud Messaging where push notifications are enabled. These providers process information to deliver their services to us. We do not sell personal information. Workspace administrators may access information submitted to their workspace. We may also disclose information when needed to protect the service, respond to lawful requests, or protect people’s rights and safety.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">Storage, security, and retention</h2>
            <p className="mt-2">Information is stored in the service infrastructure used to operate ISO Grid. We use access controls and other safeguards designed to protect it. Google Drive archive connection tokens are encrypted before being stored. No online service can guarantee absolute security.</p>
            <p className="mt-2">We keep information while an account or workspace needs it to provide the service, meet legal obligations, resolve disputes, and protect the service. Workspace administrators can manage or delete supported workspace records. To request deletion of your account or information you cannot remove yourself, email us from the address associated with your account. We will verify the request and delete or de-identify information where applicable, subject to records we must retain and backup or security needs. Deleting an ISO Grid record does not automatically delete a separate copy previously archived in your Google Drive.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">Your choices and contact</h2>
            <p className="mt-2">You can choose whether to use Google sign-in, whether to connect the optional Drive archive integration, what information to submit, and whether to enable push notifications on your device. You may ask questions or request access, correction, or deletion by contacting <a className="font-medium text-emerald-900 underline" href={`mailto:${supportEmail}`}>{supportEmail}</a>.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-slate-900">Changes to this policy</h2>
            <p className="mt-2">We may update this policy as ISO Grid changes. The current version will be published at this URL with its updated date.</p>
          </section>
        </div>

        <nav aria-label="Legal pages" className="mt-10 flex gap-5 border-t border-slate-200 pt-5 text-sm font-medium">
          <Link href="/terms" className="text-emerald-900 underline">Terms of Service</Link>
          <Link href="/" className="text-emerald-900 underline">Home</Link>
        </nav>
      </article>
    </main>
  );
}
