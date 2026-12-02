import { defaultParseSearch } from "@tanstack/router-core";
import { parseConsultPartySize } from "./consult-navigation";

/** Keep the lexical booking quantity before the router normalizes JSON search
 * values/redirects. All other search parameters retain the router's parser. */
export function parseBookingSearch(search: string) {
  const parsed: Record<string, unknown> = defaultParseSearch(search);
  const values = new URLSearchParams(search).getAll("partySize");
  if (values.length)
    parsed.partySize = parseConsultPartySize(values.length === 1 ? values[0] : values);
  return parsed;
}
