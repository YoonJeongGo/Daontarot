import type { ReactNode } from "react";
import { Calendar as CalendarIcon, Search as SearchIcon, X as XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { TimezoneNoticeToggle } from "@/components/admin-timezone-notice";
import {
  type BookingFilters,
  type DepositFilters,
  hasBookingFilters,
  hasDepositFilters,
  initialBookingFilters,
  initialDepositFilters,
} from "@/lib/admin-booking-filters";

type Field<T = string> = { id: string; value: T; onChange: (value: T) => void };

function SearchField({ id, value, onChange, placeholder }: Field & { placeholder: string }) {
  return (
    <div className="min-w-0 basis-[220px] grow">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        검색
      </Label>
      <div className="relative mt-1.5">
        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="pl-9"
        />
      </div>
    </div>
  );
}

function DateField({ id, label, value, onChange }: Field<Date | undefined> & { label: string }) {
  return (
    <div>
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            id={id}
            variant="outline"
            className={cn(
              "mt-1.5 w-[160px] justify-start font-normal",
              !value && "text-muted-foreground",
            )}
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {value ? value.toLocaleDateString("ko-KR") : "전체"}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={value}
            onSelect={onChange}
            initialFocus
            className={cn("p-3 pointer-events-auto")}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function TarotistField({ id, value, onChange, options }: Field & { options: string[] }) {
  return (
    <div>
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        타로 선생님
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="mt-1.5 w-[160px]">
          <SelectValue placeholder="전체" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">전체</SelectItem>
          {options.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function StatusField({
  id,
  value,
  onChange,
  includeCompleted = false,
}: Field & { includeCompleted?: boolean }) {
  return (
    <div>
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        상태
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="mt-1.5 w-[140px]">
          <SelectValue placeholder="전체" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">전체</SelectItem>
          <SelectItem value="pending_payment">입금 대기</SelectItem>
          <SelectItem value="confirmed">확정</SelectItem>
          <SelectItem value="cancelled">취소</SelectItem>
          {includeCompleted && <SelectItem value="completed">완료</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

type Counts = { total: number; shown: number };
type FilterProps<T> = Counts & {
  filters: T;
  onChange: (next: T) => void;
  tarotistOptions: string[];
};

function FilterBar({
  children,
  total,
  shown,
  onReset,
  notice,
}: Counts & {
  children: ReactNode;
  onReset?: () => void;
  notice?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {children}
        {onReset && (
          <Button variant="ghost" size="sm" onClick={onReset}>
            <XIcon className="h-3.5 w-3.5" />
            초기화
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        총 {total}건 중 <span className="text-gold font-medium">{shown}건</span> 표시
      </p>
      {notice}
    </div>
  );
}

export function AllBookingFilters({
  filters,
  onChange,
  tarotistOptions,
  total,
  shown,
}: FilterProps<BookingFilters>) {
  return (
    <FilterBar
      total={total}
      shown={shown}
      onReset={hasBookingFilters(filters) ? () => onChange(initialBookingFilters) : undefined}
    >
      <SearchField
        id="admin-all-search"
        placeholder="예약자명, 입금자명, 메모, 선생님"
        value={filters.search}
        onChange={(search) => onChange({ ...filters, search })}
      />
      <DateField
        id="admin-all-from"
        label="예약 시작일"
        value={filters.bookingFrom}
        onChange={(bookingFrom) => onChange({ ...filters, bookingFrom })}
      />
      <DateField
        id="admin-all-to"
        label="예약 종료일"
        value={filters.bookingTo}
        onChange={(bookingTo) => onChange({ ...filters, bookingTo })}
      />
      <TarotistField
        id="admin-all-tarotist"
        options={tarotistOptions}
        value={filters.tarotist}
        onChange={(tarotist) => onChange({ ...filters, tarotist })}
      />
      <StatusField
        id="admin-all-status"
        includeCompleted
        value={filters.status}
        onChange={(status) => onChange({ ...filters, status })}
      />
    </FilterBar>
  );
}

export function DepositReportFilters({
  filters,
  onChange,
  tarotistOptions,
  total,
  shown,
}: FilterProps<DepositFilters>) {
  return (
    <FilterBar
      total={total}
      shown={shown}
      onReset={hasDepositFilters(filters) ? () => onChange(initialDepositFilters) : undefined}
      notice={<TimezoneNoticeToggle />}
    >
      <SearchField
        id="admin-report-search"
        placeholder="예약자명, 입금자명, 메모"
        value={filters.search}
        onChange={(search) => onChange({ ...filters, search })}
      />
      <DateField
        id="admin-report-from"
        label="보고 시작일"
        value={filters.reportFrom}
        onChange={(reportFrom) => onChange({ ...filters, reportFrom })}
      />
      <DateField
        id="admin-report-to"
        label="보고 종료일"
        value={filters.reportTo}
        onChange={(reportTo) => onChange({ ...filters, reportTo })}
      />
      <TarotistField
        id="admin-report-tarotist"
        options={tarotistOptions}
        value={filters.tarotist}
        onChange={(tarotist) => onChange({ ...filters, tarotist })}
      />
      <DateField
        id="admin-booking-from"
        label="예약 시작일"
        value={filters.bookingFrom}
        onChange={(bookingFrom) => onChange({ ...filters, bookingFrom })}
      />
      <DateField
        id="admin-booking-to"
        label="예약 종료일"
        value={filters.bookingTo}
        onChange={(bookingTo) => onChange({ ...filters, bookingTo })}
      />
      <div>
        <Label htmlFor="admin-time-from" className="text-xs text-muted-foreground">
          예약 시작시간
        </Label>
        <Input
          id="admin-time-from"
          type="time"
          value={filters.timeFrom}
          onChange={(e) => onChange({ ...filters, timeFrom: e.target.value })}
          className="mt-1.5 w-[130px]"
        />
      </div>
      <div>
        <Label htmlFor="admin-time-to" className="text-xs text-muted-foreground">
          예약 종료시간
        </Label>
        <Input
          id="admin-time-to"
          type="time"
          value={filters.timeTo}
          onChange={(e) => onChange({ ...filters, timeTo: e.target.value })}
          className="mt-1.5 w-[130px]"
        />
      </div>

      <StatusField
        id="admin-report-status"
        value={filters.status}
        onChange={(status) => onChange({ ...filters, status })}
      />
    </FilterBar>
  );
}
