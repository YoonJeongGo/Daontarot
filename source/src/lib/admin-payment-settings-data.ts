import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";

export type PaymentSettings = Pick<
  Tables<"payment_settings">,
  "id" | "bank_name" | "account_number" | "account_holder" | "toss_link" | "instructions"
>;

export async function loadPaymentSettings() {
  const { data } = await supabase
    .from("payment_settings")
    .select("id, bank_name, account_number, account_holder, toss_link, instructions")
    .eq("is_active", true)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

export async function updatePaymentSettings(settings: PaymentSettings) {
  const { id, bank_name, account_number, account_holder, toss_link, instructions } = settings;
  const { error } = await supabase
    .from("payment_settings")
    .update({ bank_name, account_number, account_holder, toss_link, instructions })
    .eq("id", id);
  if (error) throw error;
}
