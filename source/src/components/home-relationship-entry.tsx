import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { playCatalogFn } from "@/lib/play.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "./ui/button";
import { SupportLoadState } from "./support-ui";

export function HomeRelationshipEntry() {
  const { user, loading } = useAuth();
  const catalog = useCommunityLoad("home:relationship", true, () => playCatalogFn());
  if (catalog.error) return <SupportLoadState {...catalog} />;
  const item = catalog.data?.items.find((c) => c.key === "relationship" && c.engine === "choice");
  if (!item) return null;
  return (
    <article className="mx-auto mt-4 max-w-md space-y-2 rounded-xl border p-4 text-left md:mx-0">
      <h2 className="break-words font-semibold">{item.title}</h2>
      <p className="break-words text-sm text-muted-foreground">{item.introduction}</p>
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : (
        <Button
          asChild
          variant="outlineGold"
          className="h-auto min-h-11 max-w-full whitespace-normal"
        >
          {user ? (
            <Link
              to="/play/$contentKey"
              params={{ contentKey: item.key }}
              search={{ from: "home" }}
            >
              {item.title} 시작하기
            </Link>
          ) : (
            <Link to="/login" search={{ redirectTo: "/play/relationship?from=home" }}>
              {item.title} 시작하기
            </Link>
          )}
        </Button>
      )}
    </article>
  );
}
