const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type CatalogLinkReportSearch = { reportLink?: string; reportRevision?: number };
export function parseCatalogLinkReportSearch(
  raw: Record<string, unknown>,
): CatalogLinkReportSearch {
  if (typeof raw.reportLink !== "string" || !id.test(raw.reportLink)) return {};
  if (raw.reportRevision === undefined) return { reportLink: raw.reportLink };
  const revision =
    typeof raw.reportRevision === "number"
      ? raw.reportRevision
      : typeof raw.reportRevision === "string" && /^\d+$/.test(raw.reportRevision)
        ? Number(raw.reportRevision)
        : NaN;
  return Number.isSafeInteger(revision) && revision >= 0
    ? { reportLink: raw.reportLink, reportRevision: revision }
    : {};
}
export function catalogLinkReportReturn(
  counselorId: string,
  linkId: string,
  revision: number,
): string {
  if (!id.test(counselorId)) return "/counselors";
  const parsed = parseCatalogLinkReportSearch({ reportLink: linkId, reportRevision: revision });
  return (
    `/counselors/${counselorId}` +
    (parsed.reportLink
      ? `?reportLink=${parsed.reportLink}&reportRevision=${parsed.reportRevision}`
      : "")
  );
}
