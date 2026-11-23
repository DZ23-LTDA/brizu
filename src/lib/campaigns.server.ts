/**
 * Processamento server-only de campanhas WhatsApp em background.
 * Rate-limit conservador para não saturar a Evolution API.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendTextForShop } from "./evolution.server";

const BATCH_SIZE = 5;
const DELAY_MS = 1200;

// New tables not in generated types yet — typed via a permissive chainable proxy
interface Chain extends PromiseLike<{ data: unknown; error: unknown }> {
  select: (cols?: string) => Chain;
  eq: (col: string, val: unknown) => Chain;
  limit: (n: number) => Chain;
  single: () => Chain;
  update: (v: Record<string, unknown>) => Chain;
  insert: (v: Record<string, unknown>) => Chain;
}
type LooseFrom = { from: (t: string) => Chain };
const db = supabaseAdmin as unknown as LooseFrom;

export async function processCampaignBatch(campaignId: string): Promise<void> {
  const { data: campaign } = await db
    .from("whatsapp_campaigns")
    .select("*")
    .eq("id", campaignId)
    .single();
  if (!campaign) return;
  const c = campaign as { id: string; shop_id: string; message: string };

  await db.from("whatsapp_campaigns").update({ status: "sending" }).eq("id", c.id);

  let sent = 0;
  let failed = 0;

  while (true) {
    const { data: batch } = await db
      .from("whatsapp_campaign_recipients")
      .select("id, phone")
      .eq("campaign_id", c.id)
      .eq("status", "pending")
      .limit(BATCH_SIZE);
    const rows = (batch ?? []) as Array<{ id: string; phone: string }>;
    if (rows.length === 0) break;

    for (const r of rows) {
      try {
        await sendTextForShop(c.shop_id, r.phone, c.message);
        await db
          .from("whatsapp_campaign_recipients")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", r.id);
        sent++;
      } catch (e) {
        failed++;
        await db
          .from("whatsapp_campaign_recipients")
          .update({ status: "failed", error: (e as Error).message?.slice(0, 500) ?? "erro" })
          .eq("id", r.id);
      }
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    }
  }

  await db
    .from("whatsapp_campaigns")
    .update({
      status: "completed",
      sent_count: sent,
      failed_count: failed,
      completed_at: new Date().toISOString(),
    })
    .eq("id", c.id);
}
