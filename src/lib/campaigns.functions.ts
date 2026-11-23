import { logger } from "@/lib/logger";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// New tables not yet in generated types — use a minimal typed builder shape
// instead of `any` so the call sites still get structural checking.
type LooseRow = Record<string, unknown>;
interface LooseResult<T = LooseRow> {
  data: T | null;
  error: { message: string } | null;
}
interface LooseBuilder {
  select: (cols?: string) => LooseBuilder;
  insert: (values: LooseRow | LooseRow[]) => LooseBuilder;
  update: (values: LooseRow) => LooseBuilder;
  eq: (col: string, val: unknown) => LooseBuilder;
  not: (col: string, op: string, val: unknown) => LooseBuilder;
  order: (col: string, opts?: { ascending?: boolean }) => LooseBuilder;
  limit: (n: number) => LooseBuilder;
  single: () => Promise<LooseResult<LooseRow>>;
  then: <R>(onFulfilled: (value: LooseResult<LooseRow[]>) => R) => Promise<R>;
}
interface LooseDb {
  from: (table: string) => LooseBuilder;
}
type AnyDb = LooseDb;
function getLooseClient(supabase: unknown): LooseDb {
  return supabase as LooseDb;
}

export const createCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { shopId: string; name: string; message: string }) => {
    if (!data.shopId || !data.name?.trim() || !data.message?.trim()) {
      throw new Error("Dados inválidos");
    }
    return data;
  })
  .handler(async ({ data, context }) => {
    const db: AnyDb = getLooseClient(context.supabase);
    const { data: row, error } = await db
      .from("whatsapp_campaigns")
      .insert({
        shop_id: data.shopId,
        name: data.name.trim(),
        message: data.message.trim(),
        created_by: context.userId,
        status: "draft",
      })
      .select("*")
      .single();
    if (error) throw error;
    return row as { id: string };
  });

export const listCampaigns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { shopId: string }) => data)
  .handler(async ({ data, context }) => {
    const db: AnyDb = getLooseClient(context.supabase);
    const { data: rows, error } = await db
      .from("whatsapp_campaigns")
      .select("*")
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    return (rows ?? []) as Array<{
      id: string;
      name: string;
      message: string;
      status: string;
      total_recipients: number;
      sent_count: number;
      failed_count: number;
      created_at: string;
    }>;
  });

export const startCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { campaignId: string }) => data)
  .handler(async ({ data, context }) => {
    const db: AnyDb = getLooseClient(context.supabase);

    const { data: campaign, error: cErr } = await db
      .from("whatsapp_campaigns")
      .select("*")
      .eq("id", data.campaignId)
      .single();
    if (cErr || !campaign) throw new Error("Campanha não encontrada");
    const c = campaign as {
      id: string;
      shop_id: string;
      message: string;
      status: string;
    };
    if (c.status !== "draft" && c.status !== "queued") {
      throw new Error(`Status atual não permite envio: ${c.status}`);
    }

    // SECURITY: only shop owners (not arbitrary members) may dispatch a mass
    // WhatsApp blast. The campaign-status update is blocked by RLS for
    // non-owners, but since we previously ignored that error and still called
    // `processCampaignBatch` (which uses supabaseAdmin and bypasses RLS),
    // any member could trigger sends. Gate explicitly before any write.
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_owner", {
      _shop_id: c.shop_id,
      _user_id: context.userId,
    });
    if (ownerErr || isOwner !== true) {
      throw new Error("forbidden: only shop owners can start campaigns");
    }

    const { data: clients, error: clErr } = await context.supabase
      .from("clients")
      .select("id, phone")
      .eq("shop_id", c.shop_id)
      .not("phone", "is", null)
      .limit(5000);
    if (clErr) throw clErr;

    const recipients = (clients ?? [])
      .filter((cl) => cl.phone)
      .map((cl) => ({
        campaign_id: c.id,
        shop_id: c.shop_id,
        client_id: cl.id,
        phone: cl.phone as string,
        status: "pending",
      }));

    if (recipients.length === 0) {
      await db
        .from("whatsapp_campaigns")
        .update({
          status: "completed",
          total_recipients: 0,
          completed_at: new Date().toISOString(),
        })
        .eq("id", c.id);
      return { queued: 0 };
    }

    const { error: rErr } = await db.from("whatsapp_campaign_recipients").insert(recipients);
    if (rErr) throw rErr;

    await db
      .from("whatsapp_campaigns")
      .update({
        status: "queued",
        total_recipients: recipients.length,
        started_at: new Date().toISOString(),
      })
      .eq("id", c.id);

    const { processCampaignBatch } = await import("./campaigns.server");
    processCampaignBatch(c.id).catch((e) => logger.error("[campaign] dispatch error", e));

    return { queued: recipients.length };
  });
