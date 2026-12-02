import { NAVER_LOCAL_CONTRACT } from "./naver-connection";

// Explicit linking only. Do not introduce signInWithOAuth or email-based account
// lookup here: Supabase automatic sign-in linking uses email matches. These
// adapters are deliberately unregistered until owned-provider/callback setup and
// browser-bound callback/account-conflict tests have been verified.
// https://supabase.com/docs/guides/auth/auth-identity-linking
// https://supabase.com/docs/reference/javascript/auth-linkidentity
export type AdditionalSocialProvider = "apple" | "naver";
export type SocialLinkPlan = {
  provider: AdditionalSocialProvider;
  label: string;
  linked: boolean;
  status: "BLOCKED";
  reason: string;
  strategy: "explicit_manual_link" | "dedicated_provider_adapter";
};
export function socialConnectionStatus(
  identities: readonly { provider: string }[],
): SocialLinkPlan[] {
  return [
    {
      provider: "apple",
      label: "Apple",
      linked: identities.some((item) => item.provider === "apple"),
      status: "BLOCKED",
      reason: "현재 Apple 계정을 추가로 연결할 수 없어요.",
      strategy: "explicit_manual_link",
    },
    {
      provider: "naver",
      label: "네이버",
      linked: identities.some((item) => item.provider === "naver"),
      status: "BLOCKED",
      reason: "현재 네이버 계정을 추가로 연결할 수 없어요.",
      strategy: "dedicated_provider_adapter",
    },
  ];
}

/** Local parser/state checks are available; external registration and account
 * linking are intentionally not enabled by their passing synthetic tests. */
export function naverLocalAdapterCapability() {
  return {
    protocol: NAVER_LOCAL_CONTRACT.protocol,
    localBoundaryAvailable: true,
    registryEnabled: NAVER_LOCAL_CONTRACT.registryEnabled,
    sessionIssuance: NAVER_LOCAL_CONTRACT.sessionIssuance,
    status: "BLOCKED_EXTERNAL_IDENTITY_INTEGRATION" as const,
  };
}
export type ManualLinkClient = {
  auth: {
    getUser: () => Promise<{ data: { user: { id: string } | null }; error: unknown }>;
    linkIdentity: (input: {
      provider: "apple";
      options: { redirectTo: string; skipBrowserRedirect: true };
    }) => Promise<unknown>;
  };
};
export type VerifiedManualLinkConfiguration = {
  enabled: boolean;
  ownedProviderVerified: boolean;
  manualLinkingVerified: boolean;
  callbackAccountBindingVerified: boolean;
  callbackUrl: string;
  appOrigin: string;
};
/** No runtime registry enables this adapter yet. Callers cannot pass arbitrary
 * provider names, emails, or an unauthenticated subject to create an identity. */
export async function prepareAppleManualLink(
  client: ManualLinkClient,
  configuration: VerifiedManualLinkConfiguration,
  expectedUserId: string,
  confirmed: boolean,
) {
  if (!confirmed || !expectedUserId) throw new Error("SOCIAL_EXPLICIT_OWNER_REQUIRED");
  if (
    ![
      configuration.enabled,
      configuration.ownedProviderVerified,
      configuration.manualLinkingVerified,
      configuration.callbackAccountBindingVerified,
    ].every((item) => item === true)
  )
    throw new Error("SOCIAL_LINK_BLOCKED");
  let callback: URL;
  let origin: URL;
  try {
    callback = new URL(configuration.callbackUrl);
    origin = new URL(configuration.appOrigin);
  } catch {
    throw new Error("SOCIAL_CALLBACK_INVALID");
  }
  if (
    callback.origin !== origin.origin ||
    callback.pathname !== "/account-settings" ||
    callback.search ||
    callback.hash ||
    callback.username ||
    callback.password ||
    (callback.protocol !== "https:" &&
      !(callback.protocol === "http:" && callback.hostname === "127.0.0.1"))
  )
    throw new Error("SOCIAL_CALLBACK_INVALID");
  const { data, error } = await client.auth.getUser();
  if (error || !data.user || data.user.id !== expectedUserId)
    throw new Error("SOCIAL_ACCOUNT_CHANGED");
  return client.auth.linkIdentity({
    provider: "apple",
    options: { redirectTo: callback.href, skipBrowserRedirect: true },
  });
}
