// Plain-language names for what a website fix changes (ADR 0008).

/** "seo:pages.Blog.title" → "Base44 SEO setting: title of every Blog page". */
export function fixTarget(kind: string, filePath: string): string {
  if (kind !== "seo") return kind === "create" ? `New file ${filePath}` : `File ${filePath}`;
  const k = filePath.slice(4);
  if (k === "home_title") return "Base44 SEO setting: home page title";
  if (k === "home_description") return "Base44 SEO setting: home page description";
  const [, page, field] = k.split(".");
  return `Base44 SEO setting: ${field} of the ${page} page type`;
}

/** What "approve" does for this kind of fix. */
export const approveLabel = (kind: string) => (kind === "seo" ? "Approve (goes live now)" : "Approve and apply");
