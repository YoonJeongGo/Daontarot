import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { inquiryPhoneTrialFn } from "@/lib/inquiry-chat.functions";
import { useSupportMutation } from "@/lib/support-client";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "./ui/button";

export function InquiryPhoneTrial({
  actorId,
  roomId,
  customer,
  canRequest,
}: {
  actorId: string;
  roomId: string;
  customer: boolean;
  canRequest: boolean;
}) {
  const run = useServerFn(inquiryPhoneTrialFn);
  const state = useCommunityLoad(
    `phone-trial:${actorId}:${roomId}`,
    true,
    () => run({ data: { actorId, roomId, action: "read" } }),
    false,
  );
  const mutation = useSupportMutation(actorId);
  const [notice, setNotice] = useState("");
  const request = state.data?.request;
  function change(action: "request" | "withdraw") {
    if (!state.data || state.loading || (action === "withdraw" && !request)) return;
    const previousId = request?.id;
    setNotice("");
    void mutation.run(
      "phone-trial:" + roomId + ":" + action,
      { previousId },
      (retryId) =>
        run({
          data: {
            actorId,
            roomId,
            action,
            requestId: action === "withdraw" ? previousId! : retryId,
          },
        }),
      (result) => {
        setNotice(
          result.request?.status === "withdrawn"
            ? "시험 요청 철회를 확인했습니다."
            : "시험 요청이 접수되었습니다.",
        );
        state.reload();
      },
    );
  }
  return (
    <section aria-label="전화 연결 시험" className="space-y-2 rounded-md border p-3">
      <h3 className="text-sm font-semibold">전화 연결 시험</h3>
      <p className="text-xs text-muted-foreground">
        이 방에서는 요청과 철회만 시험할 수 있어요. 실제 통화나 결제는 발생하지 않아요.
      </p>
      {notice && <p role="status">{notice}</p>}
      {state.loading && <p role="status">시험 요청 조회 중</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {state.data && !state.loading && (
        <p>
          현재 상태 ·{" "}
          {request?.status === "requested"
            ? "요청 대기"
            : request?.status === "withdrawn"
              ? "철회됨"
              : "요청 없음"}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {state.data &&
          !state.loading &&
          (request?.status === "requested" ? (
            <Button
              variant="outline"
              disabled={mutation.pending}
              onClick={() => change("withdraw")}
            >
              시험 요청 철회
            </Button>
          ) : (
            customer &&
            canRequest && (
              <Button disabled={mutation.pending} onClick={() => change("request")}>
                전화 연결 시험 요청
              </Button>
            )
          ))}
        <Button
          variant="outline"
          disabled={mutation.pending || state.loading}
          onClick={() => {
            mutation.clear();
            state.reload();
          }}
        >
          시험 상태 다시 조회
        </Button>
      </div>
    </section>
  );
}
