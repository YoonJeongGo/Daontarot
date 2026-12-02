import { z } from "zod";

const timestamp = z.string().datetime({ offset: true });
const projection = z.object({
  state: z.enum(["none", "scheduled", "active"]),
  startsAt: timestamp.nullable(),
  endsAt: timestamp.nullable(),
  asOf: timestamp,
  nextBoundary: timestamp.nullable(),
});
export type CatalogVacation = z.infer<typeof projection>;
export const catalogVacationReadError = "휴가 정보를 확인하지 못했어요. 다시 시도해 주세요.";

/** Public fields only. Missing/invalid data is not a verified absence of vacation. */
export function parseCatalogVacationProjection(value: unknown): CatalogVacation {
  const parsed = projection.safeParse(value);
  if (!parsed.success) throw Error(catalogVacationReadError);
  const data = parsed.data;
  if (data.state === "none") {
    if (data.startsAt !== null || data.endsAt !== null || data.nextBoundary !== null)
      throw Error(catalogVacationReadError);
    return data;
  }
  if (data.startsAt === null || data.endsAt === null || data.nextBoundary === null)
    throw Error(catalogVacationReadError);
  const start = Date.parse(data.startsAt),
    end = Date.parse(data.endsAt),
    asOf = Date.parse(data.asOf);
  if (
    end <= start ||
    (data.state === "scheduled" && (start <= asOf || Date.parse(data.nextBoundary) !== start)) ||
    (data.state === "active" &&
      (start > asOf || end <= asOf || Date.parse(data.nextBoundary) !== end))
  )
    throw Error(catalogVacationReadError);
  return data;
}

export function withCatalogVacation<T extends object>(card: T): T & { vacation: CatalogVacation } {
  if (!card || Array.isArray(card)) throw Error(catalogVacationReadError);
  return {
    ...card,
    vacation: parseCatalogVacationProjection((card as Record<string, unknown>).vacation),
  };
}

export function formatVacationTime(value: string): string {
  const date = new Date(value);
  const seconds = date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0;
  const parts = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(seconds ? { second: "2-digit" } : {}),
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}.${part("month")}.${part("day")} ${part("hour")}:${part("minute")}${seconds ? `:${part("second")}` : ""}`;
}
