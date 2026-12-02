import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";
import {
  deleteCatalogSearchFn,
  deleteCounselorViewsFn,
  getMyCounselorLibraryFn,
  setCounselorFavoriteFn,
} from "@/lib/catalog.functions";
import type { CatalogMutationResult } from "@/lib/catalog.types";
import { CatalogFailure, CounselorCatalogCard } from "./catalog-ui";
import { useCatalogAlive } from "@/lib/use-catalog-alive";

export type CounselorLibraryMode = "favorites" | "recent" | "searches";
const headings = { favorites: "찜한 선생님", recent: "최근 본 선생님", searches: "최근 검색어" };

/** The private session is replaced on account change, including pending mutations. */
export function CounselorLibrary({
  mode,
  title,
  headingLevel = 2,
}: {
  mode: CounselorLibraryMode;
  title?: string;
  headingLevel?: 1 | 2;
}) {
  const { user, loading, error } = useAuth();
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <section className="space-y-4" aria-label={title ?? headings[mode]}>
      <Heading className="font-display text-xl font-semibold">{title ?? headings[mode]}</Heading>
      {loading ? (
        <p role="status">계정을 확인하고 있어요.</p>
      ) : error ? (
        <CatalogFailure message={error} />
      ) : user ? (
        <LibrarySession key={`${user.id}:${mode}`} actorId={user.id} mode={mode} />
      ) : (
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>로그인하면 내 계정에 저장한 목록을 볼 수 있어요.</p>
          <Button variant="outlineGold" size="sm" asChild>
            <Link
              to="/login"
              search={{
                redirectTo:
                  typeof window === "undefined"
                    ? "/mypage"
                    : window.location.pathname + window.location.search,
              }}
            >
              로그인하고 보기
            </Link>
          </Button>
        </div>
      )}
    </section>
  );
}

function LibrarySession({ actorId, mode }: { actorId: string; mode: CounselorLibraryMode }) {
  const getLibrary = useServerFn(getMyCounselorLibraryFn);
  const deleteSearch = useServerFn(deleteCatalogSearchFn);
  const deleteViews = useServerFn(deleteCounselorViewsFn);
  const setFavorite = useServerFn(setCounselorFavoriteFn);
  const result = useCatalogVacationLoad(
    `catalog-library:${actorId}:${mode}`,
    true,
    () => getLibrary(),
    (data) =>
      mode === "favorites"
        ? data.favorites.map((item) => item.vacation)
        : mode === "recent"
          ? data.recentViews.map((item) => item.counselor.vacation)
          : [],
  );
  const alive = useCatalogAlive();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const mutate = async (action: () => Promise<CatalogMutationResult>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await action();
      if (!alive.current) return;
      if (saved.actorId !== actorId) throw new Error("account_changed");
      setConfirmClear(false);
      announceCommunityChange();
    } catch {
      if (alive.current) setError("목록을 변경하지 못했어요. 계정을 확인한 뒤 다시 시도해주세요.");
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  if (result.loading) return <p role="status">목록을 불러오고 있어요.</p>;
  if (result.error) return <CatalogFailure message={result.error} retry={result.reload} />;
  if (!result.data || result.data.actorId !== actorId)
    return <CatalogFailure message="현재 계정의 목록을 확인하지 못했어요." retry={result.reload} />;
  const data = result.data;
  const count =
    mode === "favorites"
      ? data.favorites.length
      : mode === "recent"
        ? data.recentViews.length
        : data.recentSearches.length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outlineGold" size="sm" disabled={busy} onClick={result.reload}>
          목록 새로고침
        </Button>
        {mode !== "favorites" && count > 0 && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmClear(true)}>
            {mode === "recent" ? "최근 본 기록 전체 삭제" : "최근 검색어 전체 삭제"}
          </Button>
        )}
      </div>
      {error && <CatalogFailure message={error} />}
      {confirmClear && (
        <div
          role="alertdialog"
          aria-label="저장 목록 전체 삭제 확인"
          className="space-y-3 rounded-xl border p-4"
        >
          <p>현재 계정의 {mode === "recent" ? "최근 본 기록" : "최근 검색어"}를 모두 삭제할까요?</p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setConfirmClear(false)}>
              유지하기
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void mutate(() =>
                  mode === "recent"
                    ? deleteViews({ data: { counselorId: null } })
                    : deleteSearch({ data: { searchId: null } }),
                )
              }
            >
              전체 삭제 확인
            </Button>
          </div>
        </div>
      )}
      {count === 0 && (
        <p className="text-sm text-muted-foreground">
          {mode === "favorites"
            ? "아직 찜한 선생님이 없습니다."
            : mode === "recent"
              ? "아직 최근 본 선생님이 없습니다."
              : "저장된 검색어가 없습니다."}
        </p>
      )}
      {mode === "searches" ? (
        <ul className="space-y-2">
          {data.recentSearches.map((item) => (
            <li
              key={item.id}
              className="flex min-w-0 items-center justify-between gap-3 rounded-xl border p-3"
            >
              <Link
                to="/counselors"
                search={{ query: item.query }}
                className="min-w-0 break-words text-sm underline underline-offset-4"
              >
                {item.query}
              </Link>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                disabled={busy}
                aria-label={`${item.query} 검색어 삭제`}
                onClick={() => void mutate(() => deleteSearch({ data: { searchId: item.id } }))}
              >
                삭제
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(mode === "favorites"
            ? data.favorites
            : data.recentViews.map((item) => item.counselor)
          ).map((counselor) => (
            <div key={counselor.id} className="min-w-0 space-y-2">
              <CounselorCatalogCard counselor={counselor} />
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label={`${counselor.name} ${mode === "favorites" ? "찜 해제" : "최근 본 기록 삭제"}`}
                onClick={() =>
                  void mutate(() =>
                    mode === "favorites"
                      ? setFavorite({ data: { counselorId: counselor.id, favorite: false } })
                      : deleteViews({ data: { counselorId: counselor.id } }),
                  )
                }
              >
                {mode === "favorites" ? "찜 해제" : "기록 삭제"}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
