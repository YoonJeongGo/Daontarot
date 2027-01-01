import { CheckCircle2, Loader2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { useCheckoutProfile } from "@/hooks/use-checkout-profile";

export function CheckoutProfile({
  form,
  onSaved,
}: {
  form: ReturnType<typeof useCheckoutProfile>["form"];
  onSaved: (name: string) => void;
}) {
  const {
    displayName,
    phone,
    profileSaving,
    profileLoaded,
    nameError,
    phoneError,
    saveProfile,
    onNameChange,
    onNameBlur,
    onPhoneChange,
    onPhoneBlur,
  } = form;
  return (
    <section
      data-testid="checkout-profile-section"
      className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-6"
    >
      <h2 className="font-display text-lg font-semibold mb-2 flex items-center gap-2">
        <UserRound className="h-5 w-5 text-gold" />내 정보
      </h2>
      <p className="text-sm text-muted-foreground mb-4">
        예약 확정 안내와 상담 시작 알림을 받으실 이름과 연락처를 입력해주세요. 입력하신 정보는 다음
        예약에도 자동으로 사용됩니다.
      </p>
      <div className="space-y-3">
        <div>
          <Label htmlFor="profile-name">이름</Label>
          <Input
            id="profile-name"
            value={displayName}
            onChange={(e) => onNameChange(e.target.value)}
            onBlur={onNameBlur}
            placeholder="예: 홍길동"
            maxLength={30}
            disabled={!profileLoaded}
            aria-invalid={!!nameError}
            aria-describedby={nameError ? "profile-name-error" : undefined}
            className={`mt-1.5 ${nameError ? "border-destructive focus-visible:ring-destructive" : ""}`}
          />
          {nameError && (
            <p id="profile-name-error" role="alert" className="mt-1 text-xs text-destructive">
              {nameError}
            </p>
          )}
        </div>
        <div>
          <Label htmlFor="profile-phone">연락처</Label>
          <Input
            id="profile-phone"
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => onPhoneChange(e.target.value)}
            onBlur={onPhoneBlur}
            placeholder="010-1234-5678"
            maxLength={20}
            disabled={!profileLoaded}
            aria-invalid={!!phoneError}
            aria-describedby={phoneError ? "profile-phone-error" : "profile-phone-hint"}
            className={`mt-1.5 ${phoneError ? "border-destructive focus-visible:ring-destructive" : ""}`}
          />
          {phoneError ? (
            <p id="profile-phone-error" role="alert" className="mt-1 text-xs text-destructive">
              {phoneError}
            </p>
          ) : (
            <p id="profile-phone-hint" className="mt-1 text-xs text-muted-foreground">
              숫자와 하이픈(-)만 입력할 수 있어요
            </p>
          )}
        </div>
        <Button
          variant="outlineGold"
          className="w-full"
          onClick={async () => {
            const name = await saveProfile();
            if (name) onSaved(name);
          }}
          disabled={profileSaving || !profileLoaded}
        >
          {profileSaving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          내 정보 저장
        </Button>
      </div>
    </section>
  );
}
