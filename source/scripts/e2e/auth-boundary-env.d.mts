export function authBoundaryEnv(
  execution: { authBoundaryKeysFile?: string; authBoundaryApproval?: boolean },
  target: { projectId: string; appOrigin: string },
  apiOrigin: string,
  mediaKey: string | undefined,
  readPrivateJson: (file: string) => unknown,
): Record<string, string>;
