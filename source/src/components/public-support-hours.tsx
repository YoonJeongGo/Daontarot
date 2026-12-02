import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getSupportSettingsFn } from "@/lib/support.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { SupportLoadState } from "./support-ui";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "./ui/sheet";

export function PublicSupportHours({ label = "운영시간 보기" }: { label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="outline">
          {label}
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom" closeLabel="닫기" className="max-h-[80dvh] overflow-y-auto">
        <SheetTitle>고객센터 운영시간</SheetTitle>
        {open && <PublishedHours />}
      </SheetContent>
    </Sheet>
  );
}

function PublishedHours() {
  const getSettings = useServerFn(getSupportSettingsFn);
  const { data, error, loading, reload } = useCommunityLoad("support:public-hours", true, () =>
    getSettings(),
  );
  return (
    <div className="mt-3">
      <SheetDescription
        className="whitespace-pre-wrap break-words"
        data-testid="support-public-hours"
      >
        {data ? data.hours || "운영시간이 아직 등록되지 않았습니다." : ""}
      </SheetDescription>
      {data?.hours && <p className="mt-2 text-sm">기준 시간대: {data.timezone}</p>}
      <SupportLoadState loading={loading} error={error} reload={reload} />
    </div>
  );
}
