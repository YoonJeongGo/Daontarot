import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAdminNotificationTest } from "@/hooks/use-admin-notification-test";
import { useAdminSchedulePreview } from "@/hooks/use-admin-schedule-preview";
import { ALL_BOOKING_STATUSES, type BookingStatus } from "@/lib/admin-settings-data";
import type { useAdminPaymentSettings } from "@/hooks/use-admin-payment-settings";

const STATUS_LABEL: Record<BookingStatus, string> = {
  pending_payment: "입금 대기",
  confirmed: "확정(입금 완료)",
  completed: "완료",
  cancelled: "취소",
};

type PaymentForm = ReturnType<typeof useAdminPaymentSettings>;

export function AdminSettingsTab({ userId, payment }: { userId: string; payment: PaymentForm }) {
  const { sendTestNotification, sendingTest } = useAdminNotificationTest(userId);
  const { blockingStatuses, toggleBlocking, saveBlockingStatuses, savingBlocking } =
    useAdminSchedulePreview();
  return (
    <TabsContent value="settings">
      <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
        <h3 className="font-medium mb-1">알림 테스트</h3>
        <p className="text-sm text-muted-foreground mb-3">
          내 계정으로 테스트 알림을 발송해 우측 상단 종 아이콘에서 확인할 수 있어요.
        </p>
        <Button variant="outline" onClick={sendTestNotification} disabled={sendingTest}>
          {sendingTest ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          테스트 알림 보내기
        </Button>
      </div>
      <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
        <h3 className="font-medium mb-1">일정 미리보기 표시 상태</h3>
        <p className="text-sm text-muted-foreground mb-3">
          상담사 일정 미리보기에서 표시할 예약 상태입니다. 이 설정은 실제 예약 가능 여부를 바꾸지
          않습니다. 취소된 예약을 제외한 기존 상담 시간에는 중복 예약할 수 없습니다.
        </p>
        <div className="flex flex-wrap gap-2 mb-4">
          {ALL_BOOKING_STATUSES.map((s) => {
            const active = blockingStatuses.includes(s);
            return (
              <button
                key={s}
                type="button"
                onClick={() => toggleBlocking(s)}
                className={`text-xs px-3 py-1.5 rounded-full border transition-all ${
                  active
                    ? "border-gold bg-gold/20 text-gold"
                    : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40"
                }`}
              >
                {active ? "✓ " : ""}
                {STATUS_LABEL[s]}
              </button>
            );
          })}
        </div>
        <Button variant="hero" onClick={saveBlockingStatuses} disabled={savingBlocking}>
          {savingBlocking ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          저장
        </Button>
      </div>
      <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-4 max-w-xl">
        <h3 className="font-medium mb-1">입금 보고와 취소 처리</h3>
        <p className="text-sm text-muted-foreground">
          취소가 완료된 예약에는 입금 보고를 할 수 없습니다. 입금 보고 후 취소 조건을 충족해
          취소하면 기존 입금 내역과 환불 대상 금액이 보존됩니다. 실제 환불 송금은 별도 확인이
          필요합니다. 현재 예약 처리에 적용되지 않는 우선순위 선택 기능은 제공하지 않습니다.
        </p>
      </div>
      <PaymentAccountForm {...payment} />
    </TabsContent>
  );
}

function PaymentAccountForm({ settings, setSettings, savingSettings, saveSettings }: PaymentForm) {
  return settings ? (
    <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 space-y-4 max-w-xl">
      <div>
        <Label htmlFor="bank">은행명</Label>
        <Input
          id="bank"
          value={settings.bank_name}
          onChange={(e) => setSettings({ ...settings, bank_name: e.target.value })}
          className="mt-1.5"
        />
      </div>
      <div>
        <Label htmlFor="account">계좌번호</Label>
        <Input
          id="account"
          value={settings.account_number}
          onChange={(e) => setSettings({ ...settings, account_number: e.target.value })}
          className="mt-1.5"
        />
      </div>
      <div>
        <Label htmlFor="holder">예금주</Label>
        <Input
          id="holder"
          value={settings.account_holder}
          onChange={(e) => setSettings({ ...settings, account_holder: e.target.value })}
          className="mt-1.5"
        />
      </div>
      <div>
        <Label htmlFor="toss">토스 송금 링크 (선택)</Label>
        <Input
          id="toss"
          value={settings.toss_link ?? ""}
          onChange={(e) => setSettings({ ...settings, toss_link: e.target.value })}
          placeholder="https://toss.me/..."
          className="mt-1.5"
        />
      </div>
      <div>
        <Label htmlFor="instructions">안내 문구</Label>
        <Textarea
          id="instructions"
          rows={4}
          value={settings.instructions ?? ""}
          onChange={(e) => setSettings({ ...settings, instructions: e.target.value })}
          className="mt-1.5"
        />
      </div>
      <Button variant="hero" onClick={saveSettings} disabled={savingSettings} className="w-full">
        {savingSettings ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Save className="h-4 w-4" />
        )}
        저장
      </Button>
    </div>
  ) : (
    <p className="text-muted-foreground">계좌 정보가 없습니다.</p>
  );
}
