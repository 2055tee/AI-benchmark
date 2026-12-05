/** Client-safe: list the {{placeholders}} used by a template. */
export function templatePlaceholders(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]);
}
