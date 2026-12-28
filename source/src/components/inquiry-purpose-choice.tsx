import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  inquiryPurposeKinds,
  inquiryPurposeLabels,
  inquiryPurposeNotice,
  type InquiryPurposeKind,
} from "@/lib/inquiry-purpose";
import { Button } from "./ui/button";
import { BOOKING_PARTY_SIZES } from "@/lib/booking-price";
import { catalogFieldClass } from "./catalog-ui";
export function PurposeSelect({
  value,
  onChange,
  disabled = false,
}: {
  value: InquiryPurposeKind | "";
  onChange: (value: InquiryPurposeKind | "") => void;
  disabled?: boolean;
}) {
  return (
    <label className="block min-w-0 space-y-1 text-sm">
      <span>문의 목적</span>
      <select
        data-testid="inquiry-purpose-select"
        className={catalogFieldClass}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as InquiryPurposeKind | "")}
      >
        <option value="">문의 목적 선택</option>
        {inquiryPurposeKinds.map((kind) => (
          <option key={kind} value={kind}>
            {inquiryPurposeLabels[kind]}
          </option>
        ))}
      </select>
    </label>
  );
}
export function PurposeNotice({ kind }: { kind?: InquiryPurposeKind | "" }) {
  const notice = inquiryPurposeNotice(kind);
  return notice ? (
    <p className="text-sm text-muted-foreground" data-testid="inquiry-purpose-support">
      {notice}
    </p>
  ) : null;
}
export function InquiryPurposeLauncher({ counselorId }: { counselorId: string }) {
  const [purpose, setPurpose] = useState<InquiryPurposeKind | "">("");
  const [chat15Party, setChat15Party] = useState<number | undefined>();
  return (
    <div className="min-w-0 space-y-2" data-testid="inquiry-purpose-launcher">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2 [&_select]:min-h-11">
        <PurposeSelect
          value={purpose}
          onChange={(next) => {
            setPurpose(next);
            setChat15Party(undefined);
          }}
        />
        <Button variant="outline" size="sm" asChild>
          <Link
            to="/messages"
            search={{
              counselorId,
              ...(purpose ? { purpose } : {}),
              ...(chat15Party ? { chat15Party } : {}),
            }}
          >
            문의하기
          </Link>
        </Button>
      </div>
      <PurposeNotice kind={purpose} />
      {purpose === "booking_availability" && (
        <fieldset className="space-y-2">
          <legend className="text-sm">희망 상담 조건</legend>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={chat15Party !== undefined}
              onChange={(event) => setChat15Party(event.target.checked ? 1 : undefined)}
            />
            채팅 상담 15분 가능 여부 묻기
          </label>
          {chat15Party !== undefined && (
            <label className="block text-sm">
              희망 인원
              <select
                className={catalogFieldClass}
                value={chat15Party}
                onChange={(event) => setChat15Party(Number(event.target.value))}
              >
                {BOOKING_PARTY_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}명
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}
    </div>
  );
}
