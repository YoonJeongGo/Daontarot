import { intentPublicGetFn } from "@/lib/intents.functions";
import type { IntentPost } from "@/lib/intents";
import { useAuth } from "@/lib/auth";
import { intentShareUrl } from "@/lib/public-share";
import { PublicShareControls } from "./public-share-controls";

export function IntentShare({ post }: { post: IntentPost }) {
  const { user, loading } = useAuth();
  if (post.visibility !== "public" || !post.publishedAt || post.hidden || loading) return null;
  return (
    <PublicShareControls
      scopeKey={`${post.id}:${post.kind}:${post.revision}:${user?.id ?? "guest"}`}
      fallbackLabel="공개 글 링크"
      prepare={async () => {
        const fresh = (await intentPublicGetFn({ data: { id: post.id, page: 1 } })).post;
        if (
          fresh.id !== post.id ||
          fresh.kind !== post.kind ||
          fresh.visibility !== "public" ||
          fresh.hidden ||
          !fresh.publishedAt
        )
          throw new Error("NOT_PUBLIC");
        if (fresh.revision !== post.revision || fresh.publishedAt !== post.publishedAt)
          throw new Error("SHARE_CHANGED");
        return {
          url: intentShareUrl(window.location.origin, fresh.kind, fresh.id),
          title: fresh.title,
        };
      }}
    />
  );
}
