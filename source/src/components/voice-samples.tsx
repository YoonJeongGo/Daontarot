import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { Offer } from "@/lib/instant-consult";
import type { CatalogQuery, CounselorCard } from "@/lib/catalog.types";
import type { DiscoverySearch } from "@/lib/catalog-discovery-state";
import { useCommunityLoad } from "@/lib/use-community-load";
import { prompts, publicReplies, voiceMatch, type Topic } from "@/lib/voice-samples";
import { Button } from "./ui/button";

type Props = {
  selected: Pick<CounselorCard, "id" | "name" | "price30min" | "todayAvailable">[];
  instant?: boolean;
  search?: CatalogQuery & DiscoverySearch;
};

export function InstantReplies({ offers }: { offers: Offer[] }) {
  const [open, setOpen] = useState(false);
  const available = offers
    .filter((o) => o.online && o.free && !o.mine && o.waiting < 20)
    .sort((a, b) => a.waiting - b.waiting)
    .slice(0, 3);
  if (available.length < 2) return null;
  const selected = available.map((o) => ({
    id: o.id,
    name: o.name,
    price30min: o.price,
    todayAvailable: false,
  }));
  return (
    <details
      className="rounded-xl border border-gold/30 px-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-3 font-medium">
        지금 신청 가능한 {available.length}명 · 첫 답변 비교
      </summary>
      <p className="mb-2 text-sm text-muted-foreground">
        대기가 짧은 순서로 최대 세 분을 보여드려요. 신청 전 대기 순서를 확인해 주세요.
      </p>
      {open && (
        <div className="mb-3">
          <SampleReplies key={selected.map((s) => s.id).join(",")} selected={selected} instant />
        </div>
      )}
    </details>
  );
}

export function SampleReplies({ selected, search, instant }: Props) {
  const ids = selected.map((s) => s.id);
  const comparing = selected.length > 1;
  const result = useCommunityLoad("samples:" + ids.join(","), !!ids.length, () =>
    publicReplies(ids),
  );
  const [topic, setTopic] = useState<Topic>();
  const [blind, setBlind] = useState<string[] | null>(null);
  const [pick, setPick] = useState("");
  if (result.loading)
    return comparing ? <p role="status">선생님의 첫 답변을 불러오고 있어요.</p> : null;
  if (!result.data)
    return comparing ? (
      <div className="text-sm">
        답변 예시를 불러오지 못했어요.{" "}
        <Button variant="outline" onClick={result.reload}>
          다시 불러오기
        </Button>
      </div>
    ) : null;
  const examples = result.data;
  const subjects = prompts
    .map((p) => ({ ...p, count: examples.filter((s) => s.answers[p.id]).length }))
    .filter((p) => p.count);
  const active =
    subjects.find((p) => p.id === topic) ?? [...subjects].sort((a, b) => b.count - a.count)[0];
  if (!active)
    return comparing ? (
      <p className="text-sm text-muted-foreground">
        아직 공개된 첫 답변이 없어요. 아래에서 상담료를 비교해 보세요.
      </p>
    ) : null;
  const concealed = blind && active.count >= 2;
  const ordered = concealed
    ? blind.flatMap((id) =>
        selected.filter(
          (s) =>
            s.id === id && examples.some((row) => row.counselorId === id && row.answers[active.id]),
        ),
      )
    : selected;
  function conceal() {
    const shuffled = [...ids];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setBlind(shuffled);
    setPick("");
  }
  return (
    <section
      aria-label="상담 첫 답변 예시"
      className="min-w-0 break-keep space-y-3 rounded-xl border border-gold/30 bg-card/40 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {comparing ? "같은 고민, 다른 첫마디" : "상담은 이렇게 시작해요"}
        </h3>
        {comparing && active.count >= 2 && (
          <Button variant="outline" type="button" onClick={blind ? () => setBlind(null) : conceal}>
            {blind ? "이름 공개하기" : "이름 가리고 읽기"}
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        선생님이 가상 질문에 미리 쓴 답변이에요. 내 고민은 전송되지 않아요.
      </p>
      {subjects.length > 1 && (
        <div role="group" aria-label="가상 질문 선택" className="flex gap-1 sm:gap-2">
          {subjects.map((p) => (
            <Button
              key={p.id}
              className="min-w-0 flex-1 px-1 sm:flex-none sm:px-4"
              type="button"
              variant={active.id === p.id ? "gold" : "outline"}
              aria-pressed={active.id === p.id}
              onClick={() => {
                setTopic(p.id);
                setBlind(null);
                setPick("");
              }}
            >
              {p.label}
              {comparing ? " · " + p.count + "명" : ""}
            </Button>
          ))}
        </div>
      )}
      <p className="font-medium leading-relaxed" aria-live="polite">
        “{active.question}”
      </p>
      {concealed && (
        <p className="text-sm text-muted-foreground">
          순서를 섞었어요. 마음에 드는 답변을 고르면 선생님과 요금이 보여요. 선택은 저장되지 않아요.
        </p>
      )}
      <div
        className={
          "grid gap-2 " +
          (selected.length === 3 ? "sm:grid-cols-3" : comparing ? "sm:grid-cols-2" : "")
        }
      >
        {ordered.map((s, i) => {
          const sample = examples.find((item) => item.counselorId === s.id);
          const text = sample?.answers[active.id];
          const summary = sample?.summary;
          const chosen = pick === s.id;
          return (
            <div
              key={s.id}
              className={
                "flex min-w-0 flex-col gap-2 rounded-lg border bg-background/60 p-3 text-sm [overflow-wrap:anywhere] " +
                (chosen ? "border-gold" : "")
              }
            >
              {comparing && (
                <strong>
                  {concealed ? "답변 " + (i + 1) : s.name}
                  {chosen && " · 내 선택"}
                </strong>
              )}
              <p className={"flex-1 leading-relaxed " + (!text ? "text-muted-foreground" : "")}>
                {text || "이 주제의 답변은 아직 없어요."}
              </p>
              {concealed ? (
                <Button
                  variant="outlineGold"
                  type="button"
                  onClick={() => {
                    setPick(s.id);
                    setBlind(null);
                  }}
                >
                  이 답변 선택
                </Button>
              ) : (
                <>
                  {text && summary && (
                    <p className="text-xs text-muted-foreground">
                      이번 예시와 말투가 비슷했어요 · 응답 {summary.total}명 중 {summary.matched}명
                    </p>
                  )}
                  {comparing && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {s.price30min > 0
                          ? "30분 " + s.price30min.toLocaleString("ko-KR") + "원"
                          : "상세에서 요금 확인"}
                        {s.todayAvailable && " · 오늘 예약 가능"}
                      </p>
                      <Button asChild variant="outlineGold">
                        {instant ? (
                          <Link
                            to="/instant"
                            search={{ counselorId: s.id }}
                            aria-label={s.name + " 대기 확인"}
                          >
                            대기 확인
                          </Link>
                        ) : (
                          <Link
                            to="/counselors/$tarotistId"
                            params={{ tarotistId: s.id }}
                            search={search}
                            aria-label={s.name + " 상담 시간 확인"}
                          >
                            상담 시간 확인
                          </Link>
                        )}
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      {pick && (
        <p role="status" className="text-sm">
          {selected.find((s) => s.id === pick)?.name} 선생님의 답변을 골랐어요. 아직 예약되지
          않았어요.
        </p>
      )}
    </section>
  );
}

export function VoiceMatch({ actorId, bookingId }: { actorId: string; bookingId: string }) {
  const result = useCommunityLoad(
    "match:" + actorId + ":" + bookingId,
    true,
    () => voiceMatch(actorId, bookingId),
    false,
  );
  const lock = useRef(false);
  const [status, setStatus] = useState<"pending" | "done" | "error" | "skip">();
  if (!result.data || result.data.state !== "ready" || !result.data.revision || status === "skip")
    return null;
  if (status === "done")
    return (
      <p role="status" className="text-sm">
        의견을 남겨 주셔서 고마워요.
      </p>
    );
  const revision = result.data.revision;
  async function submit(matches: boolean) {
    if (lock.current) return;
    lock.current = true;
    setStatus("pending");
    try {
      await voiceMatch(actorId, bookingId, { revision, matches });
      setStatus("done");
    } catch {
      setStatus("error");
    } finally {
      lock.current = false;
    }
  }
  return (
    <details className="rounded-lg border p-2 text-left text-sm">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">
        미리 본 첫 답변과 말투가 비슷했나요? (선택)
      </summary>
      <p className="text-xs text-muted-foreground">
        예시를 본 분만 한 번 응답해 주세요. 5명 이상 응답하면 합계만 공개해요.
      </p>
      {status === "error" ? (
        <Button
          variant="outline"
          onClick={() => {
            setStatus(undefined);
            result.reload();
          }}
        >
          저장 여부 다시 확인
        </Button>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button disabled={!!status} variant="outline" onClick={() => submit(true)}>
            비슷했어요
          </Button>
          <Button disabled={!!status} variant="outline" onClick={() => submit(false)}>
            달랐어요
          </Button>
          <Button disabled={!!status} variant="ghost" onClick={() => setStatus("skip")}>
            건너뛰기
          </Button>
        </div>
      )}
    </details>
  );
}
