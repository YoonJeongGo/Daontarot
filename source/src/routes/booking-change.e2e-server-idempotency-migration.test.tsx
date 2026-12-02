import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * 서버 측 변경 승인 요청 멱등성 컨트랙트 테스트.
 *
 * `bookings` 테이블에 BEFORE UPDATE 트리거가 설치되어, 동일 booking 에 대한
 * 동일 변경 요청은 최초 요청 시각을 유지하고, 별도의 입금/취소 UPDATE까지
 * 가로막지 않는 현재 함수 정의를 검사한다. 실제 실행은 booking-integrity에서 검증한다.
 *
 * 트리거가 사라지거나 조건이 약화되면 즉시 빌드가 실패한다.
 */

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

function findMigrationContaining(snippet: string): string | null {
  for (const f of readdirSync(MIGRATIONS_DIR).sort()) {
    if (!f.endsWith(".sql")) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
    if (sql.includes(snippet)) return sql;
  }
  return null;
}

function latestDedupeFunction(): string {
  for (const file of readdirSync(MIGRATIONS_DIR).sort().reverse()) {
    if (!file.endsWith(".sql")) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const start = sql.indexOf(
      "CREATE OR REPLACE FUNCTION private.bookings_dedupe_pending_reschedule()",
    );
    if (start >= 0) return sql.slice(start, sql.indexOf("END $$;", start) + 7);
  }
  throw new Error("Missing current dedupe function");
}

describe("server-side approval-request idempotency (DB trigger)", () => {
  it("정의된 트리거 함수가 마이그레이션에 존재한다", () => {
    const sql = findMigrationContaining("private.bookings_dedupe_pending_reschedule");
    expect(sql).not.toBeNull();
    expect(sql!).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+private\.bookings_dedupe_pending_reschedule/i,
    );
    expect(sql!).toMatch(
      /CREATE\s+TRIGGER\s+bookings_dedupe_pending_reschedule[\s\S]+BEFORE\s+UPDATE\s+ON\s+public\.bookings/i,
    );
  });

  it("최신 정의는 같은 요청 시각만 보존하고 관련 없는 UPDATE를 버리지 않는다", () => {
    const sql = latestDedupeFunction();
    expect(sql).toMatch(/NEW\.reschedule_status\s+IS\s+NOT\s+DISTINCT\s+FROM\s+'pending'/i);
    expect(sql).toMatch(/OLD\.reschedule_status\s+IS\s+NOT\s+DISTINCT\s+FROM\s+'pending'/i);
    expect(sql).toMatch(
      /NEW\.pending_reschedule_date\s+IS\s+NOT\s+DISTINCT\s+FROM\s+OLD\.pending_reschedule_date/i,
    );
    expect(sql).toMatch(
      /NEW\.pending_reschedule_time\s+IS\s+NOT\s+DISTINCT\s+FROM\s+OLD\.pending_reschedule_time/i,
    );
    expect(sql).toMatch(/NEW\.reschedule_requested_at\s*:=\s*OLD\.reschedule_requested_at/i);
    expect(sql).toMatch(/to_jsonb\(NEW\)[\s\S]+to_jsonb\(OLD\)/i);
    expect(sql).toMatch(/RETURN\s+NEW\s*;/i);
    expect(sql).not.toMatch(/RETURN\s+NULL\s*;/i);
  });

  it("booking 당 pending 변경 승인 요청이 1건뿐임을 보장하는 부분 유니크 인덱스가 있다", () => {
    const sql = findMigrationContaining("bookings_one_pending_reschedule_per_booking");
    expect(sql).not.toBeNull();
    expect(sql!).toMatch(
      /CREATE\s+UNIQUE\s+INDEX[\s\S]+bookings_one_pending_reschedule_per_booking[\s\S]+WHERE\s+reschedule_status\s*=\s*'pending'/i,
    );
  });
});
