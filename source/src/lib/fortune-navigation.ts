import { defaultStringifySearch } from "@tanstack/router-core";
import { z } from "zod";

export type FortuneSearch = { recordId?: string; from?: "home" | "mypage" };

const recordIdSchema = z.string().uuid().toLowerCase().optional().catch(undefined);
export function parseFortuneRecordId(value: unknown) {
  return recordIdSchema.parse(value);
}

export function parseFortuneSearch(raw: Record<string, unknown>): FortuneSearch {
  return {
    recordId: parseFortuneRecordId(raw.recordId),
    from: raw.from === "home" || raw.from === "mypage" ? raw.from : undefined,
  };
}

export function fortuneReturn(search: FortuneSearch) {
  return "/fortune" + defaultStringifySearch(parseFortuneSearch(search));
}
