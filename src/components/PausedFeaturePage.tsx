import Link from "next/link";

export function PausedFeaturePage({
  tenantSlug,
  feature,
}: {
  tenantSlug: string;
  feature: string;
}) {
  const workspaceHref = `/workspace?tenantSlug=${encodeURIComponent(tenantSlug)}&view=forms`;
  return (
    <section className="mx-auto w-full max-w-xl rounded-2xl border border-foreground/10 bg-background p-6 text-center shadow-sm sm:p-8">
      <h1 className="text-xl font-semibold">{feature} is paused</h1>
      <p className="mt-2 text-sm leading-6 text-foreground/65">
        ISO Pro is focused on forms, saved submissions, and workspace settings right now.
      </p>
      <Link href={workspaceHref} className="mt-5 inline-flex h-10 items-center rounded-lg bg-foreground px-4 text-sm font-semibold text-background">
        Go to workspace
      </Link>
    </section>
  );
}
