export type DataRow = Record<string, unknown>;
export type DatabaseResult = { data: unknown; error: { message: string } | null };
export interface BookingQuery extends PromiseLike<DatabaseResult> {
  select(columns: string): BookingQuery;
  eq(column: string, value: unknown): BookingQuery;
  maybeSingle(): PromiseLike<DatabaseResult>;
}
interface BookingClient {
  from(table: string): BookingQuery;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<DatabaseResult>;
}
export const bookingClient = (client: unknown) => client as BookingClient;
export const dataRow = (value: unknown): DataRow | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as DataRow) : null;
export const dataRows = (value: unknown): DataRow[] =>
  Array.isArray(value) ? value.map(dataRow).filter((row): row is DataRow => row !== null) : [];
