type Client = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: unknown;
  }>;
};

/** Server-derived capability. Missing migration/configuration stays unavailable. */
export async function avatarUploadCapability(client: unknown) {
  try {
    const { mediaKeyConfigured } = await import("./media-storage");
    const { avatarDecoderAvailable } = await import("@/server/avatar-image");
    const result = await (client as Client).rpc("avatar_upload_capability", {});
    const storage = result.data as { available?: unknown } | null;
    return {
      available:
        mediaKeyConfigured() &&
        avatarDecoderAvailable &&
        !result.error &&
        storage?.available === true,
      acceptedTypes: ["image/png", "image/jpeg", "image/webp"],
    };
  } catch {
    return { available: false, acceptedTypes: ["image/png", "image/jpeg", "image/webp"] };
  }
}
