import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { setSupportDocumentAudienceFn } from "@/lib/support.functions";
import { useSupportMutation } from "@/lib/support-client";
import { supportAudienceLabels, type SupportDocument } from "@/lib/support-types";
import { SupportFeedback, supportInput } from "./support-ui";
import { Button } from "./ui/button";

export type SupportAudienceDraftState = { reason: string; confirmed: boolean; pending: boolean };

export function SupportAudienceEditor({
  document,
  ownerId,
  dirty,
  onSaved,
  onDraftStateChange,
}: {
  document: SupportDocument;
  ownerId: string;
  dirty: boolean;
  onSaved: (id: string) => void;
  onDraftStateChange?: (state: SupportAudienceDraftState) => void;
}) {
  const current = document.audience ?? "public";
  const target = current === "public" ? "counselor" : "public";
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const mutation = useSupportMutation(ownerId);
  useEffect(() => {
    onDraftStateChange?.({ reason, confirmed, pending: mutation.pending });
  }, [reason, confirmed, mutation.pending, onDraftStateChange]);
  const change = useServerFn(setSupportDocumentAudienceFn);
  return (
    <section className="space-y-3 border-t pt-4" aria-label="열람 대상 변경">
      <h3 className="font-semibold">열람 대상</h3>
      <p>현재: {supportAudienceLabels[current]}</p>
      <p className="text-sm">
        변경하면 현재 게시본의 열람 대상도 바뀝니다. 문서 내용을 확인해 주세요.
      </p>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!confirmed || dirty || !reason.trim()) return;
          const data = {
            documentId: document.id,
            expectedRevision: document.revision,
            expectedPublicationRevision: document.publicationRevision,
            expectedAudience: current,
            audience: target,
            confirmed: true as const,
            reason: reason.trim(),
          };
          void mutation.run(
            `audience:${document.id}`,
            data,
            (requestId) => change({ data: { ...data, requestId } }),
            () => {
              setReason("");
              setConfirmed(false);
              onSaved(document.id);
            },
          );
        }}
      >
        <label className="block">
          변경 사유
          <textarea
            className={supportInput}
            value={reason}
            required
            maxLength={500}
            disabled={mutation.pending || dirty}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={mutation.pending || dirty}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>
            저장본 {document.revision}의 열람 대상을 ‘{supportAudienceLabels[target]}’로 변경합니다.
          </span>
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={mutation.pending || dirty || !confirmed || !reason.trim()}
        >
          열람 대상 변경
        </Button>
      </form>
      <SupportFeedback {...mutation} />
    </section>
  );
}
