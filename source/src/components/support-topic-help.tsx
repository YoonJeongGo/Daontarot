import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { listSupportDocumentsFn } from "@/lib/support.functions";
import { supportTopicLabels, type SupportTopic } from "@/lib/support-types";
import { useCommunityLoad } from "@/lib/use-community-load";
import { SupportLoadState, supportInput } from "./support-ui";
import { Button } from "./ui/button";

export function SupportTopicSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: SupportTopic;
  onChange: (value: SupportTopic) => void;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      문의 주제
      <select
        className={supportInput}
        data-testid="support-topic"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as SupportTopic)}
      >
        {Object.entries(supportTopicLabels).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SupportTopicHelp({
  topic,
  disabled = false,
}: {
  topic: SupportTopic;
  disabled?: boolean;
}) {
  if (topic !== "booking" && topic !== "onboarding")
    return (
      <Link className="inline-block underline" to="/help">
        자주 묻는 질문에서 찾아보기
      </Link>
    );
  return <PublishedHelp key={topic} topic={topic} disabled={disabled} />;
}
function PublishedHelp({
  topic,
  disabled,
}: {
  topic: "booking" | "onboarding";
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const list = useServerFn(listSupportDocumentsFn);
  const result = useCommunityLoad(
    "support:topic-help:" + topic,
    open,
    () => list({ data: { kind: "faq", purpose: topic, query: "", page: 1 } }),
    false,
  );
  const label = topic === "booking" ? "예약" : "입점";
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        aria-controls={panelId}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {label} 문의 도움말
      </Button>
      <div id={panelId} hidden={!open}>
        {open && (
          <section className="space-y-2 rounded-md border p-3" aria-label={label + " 관련 안내"}>
            <SupportLoadState {...result} />
            {result.data &&
              (result.data.items.length ? (
                <ul className="space-y-2">
                  {result.data.items.slice(0, 3).map((doc) => (
                    <li key={doc.id}>
                      <details>
                        <summary className="cursor-pointer font-medium">{doc.title}</summary>
                        <p className="whitespace-pre-wrap break-words py-2">{doc.body}</p>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>이 주제로 게시된 질문이 없습니다.</p>
              ))}
            <Link to="/help" search={{ purpose: topic }} className="inline-block underline">
              {label} 자주 묻는 질문 전체 보기
            </Link>
            {topic === "onboarding" && (
              <Link to="/counselor-apply" className="ml-4 inline-block underline">
                입점 신청서 열기
              </Link>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
