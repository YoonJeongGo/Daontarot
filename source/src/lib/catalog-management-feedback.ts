import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

export const catalogManagementNotices = {
  authentication: AUTHENTICATION_REQUIRED_MESSAGE,
  forbidden: "이 상담사 정보를 관리할 권한이 없습니다.",
  conflict: "다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요.",
  invalid: "입력 내용을 확인해 주세요.",
  unknown: "처리 결과를 확인하지 못했어요. 최신 내용을 확인해 주세요.",
} as const;
export type CatalogManagementFailure = keyof typeof catalogManagementNotices;

// Only exact raised messages from the existing profile/FAQ RPCs are classified.
// SQLSTATE alone, substring matches and a rejected transport are not a DB refusal.
const raisedMessages: Readonly<Record<string, Exclude<CatalogManagementFailure, "unknown">>> = {
  LINK_AUTH_REQUIRED: "authentication",
  LINK_FORBIDDEN: "forbidden",
  LINK_UNAVAILABLE: "conflict",
  LINK_CONFLICT: "conflict",
  LINK_INVALID: "invalid",
  "Authentication required": "authentication",
  "Counselor management access required": "forbidden",
  "Profile changed; reload before saving": "conflict",
  "Extensions changed; reload": "conflict",
  "FAQ changed; reload": "conflict",
  "Venue changed; reload": "conflict",
  "Invalid profile": "invalid",
  "Unsupported services or revision": "invalid",
  "Invalid profile lists": "invalid",
  "Profile list limit exceeded": "invalid",
  "Invalid tag": "invalid",
  "Duplicate tags": "invalid",
  "Invalid profile text": "invalid",
  "Invalid profile text or URL": "invalid",
  "Invalid case": "invalid",
  "Invalid external link": "invalid",
  "Invalid settings": "invalid",
  "Invalid extension revision or fields": "invalid",
  "Invalid public area or FAQ limit": "invalid",
  "Invalid FAQ": "invalid",
  "Publication revision required": "invalid",
};

export function catalogManagementRpcNotice(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    const { code, message } = error;
    if (code === "P0001" && typeof message === "string" && Object.hasOwn(raisedMessages, message))
      return catalogManagementNotices[raisedMessages[message]];
  }
  return catalogManagementNotices.unknown;
}

/** Client classification accepts only our fixed notices, never a server diagnostic. */
export function classifyCatalogManagementFailure(error: unknown): CatalogManagementFailure {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  for (const key of Object.keys(catalogManagementNotices) as CatalogManagementFailure[])
    if (message === catalogManagementNotices[key]) return key;
  return "unknown";
}
export function safeCatalogManagementError(error: unknown): string {
  return catalogManagementNotices[classifyCatalogManagementFailure(error)];
}

export function parseCatalogManagementInput<T>(
  schema: { parse(input: unknown): T },
  input: unknown,
): T {
  try {
    return schema.parse(input);
  } catch {
    throw new Error(catalogManagementNotices.invalid);
  }
}

export async function callCatalogManagement<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown>,
  validate: (value: unknown) => T,
): Promise<T> {
  let response: { data: unknown; error: unknown };
  try {
    response = await (
      client as {
        rpc(
          name: string,
          args: Record<string, unknown>,
        ): PromiseLike<{ data: unknown; error: unknown }>;
      }
    ).rpc(name, args);
  } catch {
    throw new Error(catalogManagementNotices.unknown);
  }
  if (!response || typeof response !== "object") throw new Error(catalogManagementNotices.unknown);
  if (response.error) throw new Error(catalogManagementRpcNotice(response.error));
  try {
    return validate(response.data);
  } catch {
    // A write may have committed before an unusable response. Do not call it a refusal.
    throw new Error(catalogManagementNotices.unknown);
  }
}
