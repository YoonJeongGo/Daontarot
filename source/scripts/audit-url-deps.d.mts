/** Throws when manifest, lock URL/integrity, and installed name/version cannot
 * be matched to an independently verified artifact. Callers must fail closed.
 * Returned packages use the verified artifact version, not untrusted metadata.
 */
export function auditUrlDependencies(cwd?: string): Promise<{
  report: Record<string, unknown[]>;
  packages: string[];
}>;
