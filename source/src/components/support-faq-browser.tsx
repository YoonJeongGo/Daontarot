import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { listCounselorSupportDocumentsFn, listSupportDocumentsFn } from "@/lib/support.functions";
import {
  supportActionLabels,
  supportPurposeLabels,
  type SupportDocument,
} from "@/lib/support-types";
import {
  parseSupportDocumentSearch,
  supportDocumentReturn,
  type SupportDocumentSearch,
} from "@/lib/support-document-navigation";
import { Button } from "./ui/button";
import { CounselorScreeningFaq } from "./counselor-screening-faq";
import {
  SupportFrame,
  AuthConnectionRetry,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

export type FaqNavigation = {
  searchState?: SupportDocumentSearch;
  onSearchChange?: (next: SupportDocumentSearch, replace?: boolean) => void;
};
export function SupportFaqBrowser(props: FaqNavigation) {
  return (
    <SupportFrame title="자주 묻는 질문">
      <CounselorScreeningFaq />
      <FaqBrowser {...props} audience="public" />
      <nav aria-label="관련 서비스" className="flex flex-wrap gap-4 underline">
        <Link to="/counselors">작명·부적·강의 문의할 선생님 찾기</Link>
        <Link to="/account-settings">계정 설정·탈퇴 신청</Link>
        <Link to="/policies" search={{ policy: "privacy" }}>
          개인정보 처리방침
        </Link>
      </nav>
    </SupportFrame>
  );
}
export function CounselorGuidePage(props: FaqNavigation) {
  const { user, loading, error } = useAuth();
  return (
    <SupportFrame title="상담사 업무 안내">
      <Link to="/help" search={{ purpose: "onboarding" }} className="underline">
        입점 자주 묻는 질문
      </Link>
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : !user ? (
        <div className={supportPanel}>
          <p>상담사 업무 안내를 읽으려면 로그인해 주세요.</p>
          <Button asChild>
            <Link
              to="/login"
              search={{
                redirectTo: supportDocumentReturn(
                  "/counselor-guide",
                  props.searchState ?? parseSupportDocumentSearch({}),
                ),
              }}
            >
              로그인
            </Link>
          </Button>
        </div>
      ) : (
        <FaqBrowser key={user.id} {...props} audience="counselor" ownerId={user.id} />
      )}
    </SupportFrame>
  );
}
function DocumentAction({ document }: { document: SupportDocument }) {
  const action = document.action ?? "none";
  if (action === "none") return null;
  if (action === "inquiry") {
    const topic = document.purpose;
    return (
      <Button asChild variant="outline">
        <Link
          to="/support"
          search={topic === "booking" || topic === "onboarding" ? { topic } : undefined}
        >
          {supportActionLabels.inquiry}
        </Link>
      </Button>
    );
  }
  const to = action === "booking" ? "/consult" : "/counselor-apply";
  return (
    <Button asChild variant="outline">
      <Link to={to}>{supportActionLabels[action]}</Link>
    </Button>
  );
}
function FaqBrowser({
  audience,
  ownerId,
  searchState,
  onSearchChange,
}: FaqNavigation & { audience: "public" | "counselor"; ownerId?: string }) {
  const [local, setLocal] = useState(() => parseSupportDocumentSearch({}));
  const value = searchState ?? local;
  const change = (next: SupportDocumentSearch, replace = false) =>
    onSearchChange ? onSearchChange(next, replace) : setLocal(next);
  const [query, setQuery] = useState(value.query);
  useEffect(() => setQuery(value.query), [value.query]);
  const listPublic = useServerFn(listSupportDocumentsFn);
  const listPrivate = useServerFn(listCounselorSupportDocumentsFn);
  const [permissionEpoch, setPermissionEpoch] = useState(0);
  // The epoch is part of the read key: a recheck hides old private content on
  // the next render, before waiting for a caller-authorized response.
  useEffect(() => {
    if (audience !== "counselor") return;
    const refresh = () => setPermissionEpoch((old) => old + 1);
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("daon:community-changed", refresh);
    document.addEventListener("visibilitychange", visible);
    const timer = setInterval(refresh, 30_000);
    const channel =
      typeof window.BroadcastChannel === "function" ? new BroadcastChannel("daon-community") : null;
    if (channel)
      channel.onmessage = (event) => {
        if (event.data === "changed") refresh();
      };
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("daon:community-changed", refresh);
      document.removeEventListener("visibilitychange", visible);
      channel?.close();
    };
  }, [audience]);
  const result = useCommunityLoad(
    `support:faq:${audience}:${ownerId ?? "guest"}:${value.query}:${value.page}:${value.purpose}:${permissionEpoch}`,
    true,
    () =>
      (audience === "public" ? listPublic : listPrivate)({
        data: { kind: "faq", query: value.query, page: value.page, purpose: value.purpose },
      }),
    audience === "public",
    false,
    audience === "counselor"
      ? () => "현재 계정의 업무 안내 권한이나 연결을 확인하지 못했어요."
      : undefined,
  );
  return (
    <>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          change({ ...value, query: query.trim(), page: 1, open: undefined });
        }}
      >
        <label className="min-w-0 flex-1">
          자주 묻는 질문 검색
          <input
            className={supportInput}
            data-testid="support-document-search"
            maxLength={100}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="min-w-0">
          안내 목적
          <select
            className={supportInput}
            value={value.purpose}
            onChange={(event) =>
              change({
                ...value,
                purpose: event.target.value as SupportDocumentSearch["purpose"],
                page: 1,
                open: undefined,
              })
            }
          >
            <option value="all">전체</option>
            {Object.entries(supportPurposeLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit">검색</Button>
      </form>
      <SupportLoadState
        loading={result.loading}
        error={result.error}
        reload={() =>
          audience === "counselor" ? setPermissionEpoch((old) => old + 1) : result.reload()
        }
      />
      {result.data && (
        <>
          {!result.data.items.length ? (
            <p className={supportPanel}>
              {value.query ? "검색 결과가 없습니다." : "게시된 질문이 없습니다."}
            </p>
          ) : (
            <div className="space-y-4">
              {result.data.items.map((item) => (
                <details
                  className={supportPanel}
                  key={item.id}
                  open={value.open === item.id}
                  data-testid="support-public-document"
                >
                  <summary
                    className="cursor-pointer break-words font-semibold"
                    onClick={(event) => {
                      event.preventDefault();
                      change(
                        { ...value, open: value.open === item.id ? undefined : item.id },
                        true,
                      );
                    }}
                  >
                    {item.title}
                  </summary>
                  <p className="text-sm text-muted-foreground">
                    {item.category} · {supportPurposeLabels[item.purpose ?? "general"]}
                  </p>
                  <p
                    className="whitespace-pre-wrap break-words"
                    data-testid="support-public-document-body"
                  >
                    {item.body}
                  </p>
                  <DocumentAction document={item} />
                </details>
              ))}
            </div>
          )}
          <SupportPager
            {...result.data}
            onPage={(page) => change({ ...value, page, open: undefined })}
          />
        </>
      )}
    </>
  );
}
