import { useEffect, useRef, useState } from "react";
import {
  clipboardShareAdapter,
  nativeShareAdapter,
  runPublicShare,
  type PublicSharePayload,
} from "@/lib/public-share";
import { Button } from "./ui/button";

export function PublicShareControls({
  scopeKey,
  prepare,
  copyLabel = "링크 복사",
  fallbackLabel = "공개 링크",
}: {
  scopeKey: string;
  prepare: () => Promise<PublicSharePayload>;
  copyLabel?: string;
  fallbackLabel?: string;
}) {
  // Keyed state ensures old account/content results disappear during render, before effects run.
  return (
    <Controls
      key={scopeKey}
      prepare={prepare}
      copyLabel={copyLabel}
      fallbackLabel={fallbackLabel}
    />
  );
}

function Controls({
  prepare,
  copyLabel,
  fallbackLabel,
}: Omit<Parameters<typeof PublicShareControls>[0], "scopeKey">) {
  const active = useRef(true),
    busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState("");
  const [nativeAvailable, setNativeAvailable] = useState(false);
  useEffect(() => {
    active.current = true;
    setNativeAvailable(typeof navigator.share === "function");
    return () => {
      active.current = false;
    };
  }, []);
  const send = async (mode: "copy" | "share") => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setNotice("");
    setFallback("");
    try {
      const payload = await prepare();
      if (!active.current) return;
      const result = await runPublicShare(
        mode === "copy" ? clipboardShareAdapter(navigator) : nativeShareAdapter(navigator),
        payload,
        mode,
      );
      if (!active.current) return;
      if (result.status === "copied") setNotice("링크를 복사했어요.");
      else if (result.status === "handed-off")
        setNotice("공유 앱에 링크를 전달했어요. 수신 여부는 해당 앱에서 확인해 주세요.");
      else if (result.status === "cancelled") setNotice("공유를 취소했어요.");
      else {
        setFallback(result.url);
        setNotice(
          result.status === "unsupported"
            ? "이 기기에서는 지원하지 않아요. 링크를 선택해 복사해 주세요."
            : "연결하지 못했어요. 링크를 선택해 복사해 주세요.",
        );
      }
    } catch (error) {
      if (active.current)
        setNotice(
          error instanceof Error && error.message === "SHARE_CHANGED"
            ? "내용이 바뀌었어요. 최신 내용을 확인한 뒤 다시 선택해 주세요."
            : "지금은 공유할 수 없어요.",
        );
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  return (
    <div className="space-y-2" aria-busy={pending}>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={pending} onClick={() => void send("copy")}>
          {copyLabel}
        </Button>
        {nativeAvailable && (
          <Button variant="outline" disabled={pending} onClick={() => void send("share")}>
            공유
          </Button>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm break-words">
          {notice}
        </p>
      )}
      {fallback && (
        <label className="block text-sm">
          {fallbackLabel}
          <input
            className="mt-1 w-full min-w-0 rounded border bg-background p-2"
            value={fallback}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </div>
  );
}
