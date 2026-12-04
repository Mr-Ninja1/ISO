import type { Metadata } from "next";
import Link from "next/link";
import { getSupportEmail } from "@/lib/supportContact";

export const metadata: Metadata = {
  title: "Terms of Service | ISO Grid",
  description: "Terms for using ISO Grid.",
};

const updated = "December 4, 2026";

export default function TermsPage() {
  const supportEmail = getSupportEmail();

  return (
    <main className="min-h-dvh bg-[#f5f7f5] px-5 py-10 text-[#142522] sm:py-16">
      <article className="mx-auto max-w-3xl rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <Link href="/" className="text-sm font-semibold text-emerald-900 hover:underline">ISO Grid</Link>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight sm:text-4xl">Terms of Service</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated: {updated}</p>
        <p className="mt-6 leading-7 text-slate-700">These terms apply when you access or use ISO Grid at isopro.me and its related web and mobile services. By using ISO Grid, you agree to these terms. If you use it for an organization, you confirm that you are authorized to accept these terms for that organization.</p>

        <div className="mt-8 space-y-7 text-sm leading-7 text-slate-700">
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Your account and workspace</h2>
            <p className="mt-2">Keep your sign-in credentials secure and provide accurate account information. You are responsible for activity under your account and for managing access granted to staff in your workspace. Tell us promptly if you believe an account has been accessed without permission.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Your content and responsibilities</h2>
            <p className="mt-2">You retain responsibility for the prompts, documents, forms, answers, staff details, photos, and other content you or your team add to ISO Grid. You must have the rights and permissions needed to submit that content and must use the service lawfully. Do not use ISO Grid to infringe others’ rights, compromise the service, or upload unlawful or harmful material.</p>
            <p className="mt-2">Workspace administrators are responsible for informing their staff and other form participants about information collection and use that applies to their workspace, and for deciding who may access workspace information.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">AI-generated content</h2>
            <p className="mt-2">AI tools can draft or refine forms from your instructions and uploaded material. Results can be inaccurate, incomplete, or unsuitable for your situation. You must review and validate generated forms and any resulting operational, safety, quality, or compliance decisions. ISO Grid does not certify that a form or workflow meets a particular law, ISO standard, or audit requirement.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Third-party services</h2>
            <p className="mt-2">Some features rely on third-party services such as Google sign-in, Google Gemini, optional Google Drive archiving, Supabase, Microsoft Azure, and Firebase Cloud Messaging. Their availability and handling of information are subject to their own terms and privacy practices. Optional integrations can be disconnected in ISO Grid settings where available.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Availability and changes</h2>
            <p className="mt-2">We work to keep ISO Grid available and secure, but do not promise uninterrupted or error-free operation. We may update, suspend, or discontinue features to maintain or improve the service, comply with law, or address security or operational needs. Keep copies of records that you need independently of the service.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Suspension or termination</h2>
            <p className="mt-2">We may restrict or suspend access if necessary to protect users or the service, respond to unlawful use, or address a material breach of these terms. You may stop using ISO Grid at any time. For account or data deletion requests, contact us using the address below.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Disclaimers and liability</h2>
            <p className="mt-2">To the extent permitted by applicable law, ISO Grid is provided on an “as available” basis. Nothing in these terms excludes rights or liability that cannot legally be excluded. To the extent permitted by law, we are not responsible for indirect or consequential loss arising from use of the service, including reliance on unreviewed AI output or loss of records that you did not keep a separate copy of.</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-slate-900">Changes and contact</h2>
            <p className="mt-2">We may update these terms by publishing a new version at this URL. Continued use after an update means you accept the revised terms. Questions can be sent to <a className="font-medium text-emerald-900 underline" href={`mailto:${supportEmail}`}>{supportEmail}</a>.</p>
          </section>
        </div>

        <nav aria-label="Legal pages" className="mt-10 flex gap-5 border-t border-slate-200 pt-5 text-sm font-medium">
          <Link href="/policy" className="text-emerald-900 underline">Privacy Policy</Link>
          <Link href="/" className="text-emerald-900 underline">Home</Link>
        </nav>
      </article>
    </main>
  );
}
