import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  getCurrentPublicPolicyFn,
  getSupportDocumentFn,
  listSupportDocumentsFn,
} from "@/lib/support.functions";
import { supportDate } from "@/lib/support-format";
import {
  supportDocumentLabels,
  supportPolicyLabels,
  type SupportDocument,
} from "@/lib/support-types";
import { type PolicySearch, type PublicationSearch } from "@/lib/support-document-navigation";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "./ui/button";
import { NoticeBody } from "./notice-body";
import {
  SupportFrame,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

type Kind = "notice" | "policy";
type Props = {
  kind: Kind;
  search: PolicySearch;
  onSearch: (value: PublicationSearch) => void;
};

function PublicationBody({ document }: { document: SupportDocument }) {
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {document.kind === "policy"
          ? (supportPolicyLabels[document.category] ?? document.category)
          : document.category}
        {" · 버전 "}
        {document.version} · 게시 {supportDate(document.publishedAt)}
      </p>
      <p className="whitespace-pre-wrap break-words" data-testid="support-public-document-body">
        {document.kind === "notice" ? <NoticeBody body={document.body} /> : document.body}
      </p>
      {document.kind === "policy" && document.category === "marketing" && (
        <Link to="/account-settings" className="inline-block py-2 underline">
          메일 수신 설정
        </Link>
      )}
    </>
  );
}

function PublicationDetail({
  kind,
  id,
  search,
}: {
  kind: Kind;
  id: string;
  search: PublicationSearch;
}) {
  const get = useServerFn(getSupportDocumentFn);
  const result = useCommunityLoad(
    `publication:${kind}:${id}`,
    true,
    async () => {
      const { document } = await get({ data: { documentId: id } });
      if (document.id !== id || document.kind !== kind) throw new Error("Document unavailable");
      return document;
    },
    true,
    false,
    () => "현재 게시 문서를 불러올 수 없습니다.",
  );
  return (
    <SupportFrame title={supportDocumentLabels[kind]}>
      <Link
        to={kind === "policy" ? "/policies" : "/notices"}
        search={{ query: search.query, page: search.page }}
        className="inline-block py-2 underline"
      >
        목록으로
      </Link>
      <SupportLoadState {...result} />
      {result.data && (
        <article className={supportPanel} data-testid="support-public-document">
          <h2 className="break-words text-lg font-semibold">{result.data.title}</h2>
          <PublicationBody document={result.data} />
        </article>
      )}
    </SupportFrame>
  );
}

function PublicationList({ kind, search, onSearch }: Props) {
  const list = useServerFn(listSupportDocumentsFn);
  const [draft, setDraft] = useState(search.query);
  useEffect(() => setDraft(search.query), [search.query]);
  const result = useCommunityLoad(
    `support:public:${kind}:${search.query}:${search.page}`,
    true,
    () => list({ data: { kind, query: search.query, page: search.page } }),
  );
  return (
    <SupportFrame title={supportDocumentLabels[kind]}>
      <form
        className="flex flex-wrap gap-3 items-end"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch({ query: draft.trim(), page: 1 });
        }}
      >
        <label className="min-w-0 flex-1">
          {supportDocumentLabels[kind]} 검색
          <input
            className={supportInput}
            data-testid="support-document-search"
            value={draft}
            maxLength={100}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <Button type="submit">검색</Button>
      </form>
      <SupportLoadState {...result} />
      {result.data && (
        <>
          {result.data.items.length === 0 ? (
            <p className={supportPanel}>
              {search.query ? "검색 결과가 없습니다." : "게시된 문서가 없습니다."}
            </p>
          ) : (
            <div className="space-y-4">
              {result.data.items.map((document) => (
                <details
                  className={supportPanel}
                  key={`${document.id}:${document.revision}`}
                  data-testid="support-public-document"
                >
                  <summary className="cursor-pointer font-semibold break-words">
                    {document.title}
                  </summary>
                  <PublicationBody document={document} />
                  <Link
                    to={kind === "policy" ? "/policies" : "/notices"}
                    search={{ ...search, open: document.id }}
                    className="inline-block py-2 underline"
                  >
                    문서 열기
                  </Link>
                </details>
              ))}
            </div>
          )}
          <SupportPager {...result.data} onPage={(page) => onSearch({ ...search, page })} />
        </>
      )}
      {kind === "policy" && (
        <p className="text-sm text-muted-foreground">
          정책 종류별 현재 게시 문서입니다. 운영자가 아직 게시하지 않은 정책은 이 목록에 나타나지
          않습니다.
        </p>
      )}
    </SupportFrame>
  );
}

function CurrentPolicy({ category }: { category: NonNullable<PolicySearch["policy"]> }) {
  const get = useServerFn(getCurrentPublicPolicyFn);
  const state = useCommunityLoad("current-public-policy:" + category, true, async () => {
    const result = await get({ data: category });
    if (
      result.document &&
      (result.document.kind !== "policy" ||
        result.document.category !== category ||
        !result.document.publishedAt ||
        result.document.revision !== result.document.publishedRevision)
    ) {
      throw new Error("현재 게시 문서를 확인할 수 없습니다.");
    }
    return result;
  });
  return (
    <SupportFrame title={supportPolicyLabels[category]}>
      <Link to="/policies" search={{ query: "", page: 1 }} className="inline-block py-2 underline">
        정책 목록
      </Link>
      <SupportLoadState {...state} />
      {state.data &&
        (state.data.document ? (
          <article className={supportPanel}>
            <h2 className="break-words text-lg font-semibold">{state.data.document.title}</h2>
            <PublicationBody document={state.data.document} />
          </article>
        ) : (
          <p className={supportPanel}>현재 게시된 문서가 없습니다.</p>
        ))}
    </SupportFrame>
  );
}
export function PublicDocumentLibrary(props: Props) {
  if (props.kind === "policy" && props.search.policy)
    return <CurrentPolicy category={props.search.policy} />;
  return props.search.open ? (
    <PublicationDetail kind={props.kind} search={props.search} id={props.search.open} />
  ) : (
    <PublicationList {...props} />
  );
}
