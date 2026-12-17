/** Upload templates a project offers next to Update data (settings.uploadTemplates). */
export interface UploadTemplate { id: string; label: string; fileName: string; unit?: string }
export function uploadTemplatesOf(settings: Record<string, unknown> | undefined): UploadTemplate[] {
  const list = settings?.uploadTemplates;
  if (!Array.isArray(list)) return [];
  return list.filter((t): t is UploadTemplate => Boolean(t) && typeof t === "object" && typeof (t as UploadTemplate).id === "string" && typeof (t as UploadTemplate).label === "string")
    .map((t) => ({ ...t, fileName: typeof t.fileName === "string" && t.fileName ? t.fileName : t.label }));
}
