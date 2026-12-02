import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { setCatalogNoteListingFn } from "@/lib/catalog.functions";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "./ui/button";
import { SupportFeedback } from "./support-ui";

export function CatalogNoteListing({
  actorId,
  counselorId,
  value,
  reload,
}: {
  actorId: string;
  counselorId: string;
  value: { published: boolean; revision: number };
  reload: () => void;
}) {
  const save = useServerFn(setCatalogNoteListingFn);
  const change = useSupportMutation(actorId + ":" + counselorId);
  const [shown, setShown] = useState(value);
  const update = () => {
    const data = {
      expectedActorId: actorId,
      counselorId,
      revision: shown.revision,
      publish: !shown.published,
    };
    void change.run("catalog-note-listing", data, () => save({ data }), setShown);
  };
  return (
    <section className="space-y-2 rounded-xl border p-4" aria-label="상담노트 지원 표시">
      <h2 className="font-semibold">상담노트 지원 표시</h2>
      <p>{shown.published ? "목록에 공개 중" : "비공개"}</p>
      <Button type="button" variant="outline" disabled={change.pending} onClick={update}>
        {shown.published ? "공개 해제" : "목록에 공개"}
      </Button>
      {change.error && (
        <Button type="button" variant="ghost" onClick={reload}>
          최신 상태 확인
        </Button>
      )}
      <SupportFeedback {...change} />
    </section>
  );
}
