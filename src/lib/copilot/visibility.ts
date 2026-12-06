/** When to show ISO Pro AI navigation chat (not form-builder Gemini AI). */
export function shouldShowBrandCopilot(pathname: string, offline: boolean): boolean {
  if (offline) return false;
  if (pathname.includes("/templates/new") || pathname.includes("/templates/import-document")) return false;
  return true;
}
