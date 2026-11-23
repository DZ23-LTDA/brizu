import { logger } from "@/lib/logger";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const ShopSchema = z
  .object({
    shopId: z.string().uuid(),
  })
  .strict();

type EvolutionQr = {
  base64?: string;
  code?: string;
  pairingCode?: string;
  count?: number;
  qrcode?: EvolutionQr;
};

const isPermissionError = (message: string) => /401|403|unauthorized|forbidden/i.test(message);

/**
 * SECURITY: confirm the caller is a member (status) or owner (connect/logout)
 * of the explicit shop and prevents an instance from being claimed across
 * tenants. Without this gate any authenticated user could DoS or hijack a
 * shop's WhatsApp by guessing its instance name.
 */
export async function resolveEvolutionShopAccess(
  userId: string,
  shopId: string,
  requireOwner: boolean,
  requireInstance = false,
): Promise<
  | { ok: true; shopId: string; instanceName: string | null }
  | { ok: false; error: "forbidden" | "no_instance" }
> {
  // `whatsapp_instance_name` is sensitive and revoked from `authenticated`.
  // Resolve it with service role only after the caller supplied an explicit
  // shop, then enforce membership/ownership. Provider mutations only use the
  // persisted binding returned here; the browser never chooses an instance.
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const rpc = requireOwner ? "is_shop_primary_owner" : "is_shop_member";
  const { data: allowed, error: accessError } = await supabaseAdmin.rpc(rpc, {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (accessError || allowed !== true) return { ok: false, error: "forbidden" };

  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("id, whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (shopError || !shop) return { ok: false, error: "forbidden" };

  const instanceName =
    (shop as { whatsapp_instance_name?: string | null }).whatsapp_instance_name?.trim() || null;
  if (requireInstance && !instanceName) return { ok: false, error: "no_instance" };
  return { ok: true, shopId, instanceName };
}

export const evolutionStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, false);
    if (!access.ok) return { ok: false as const, error: access.error };
    try {
      const { getEvolutionStatus } = await import("@/lib/quest/whatsapp.server");
      const status = await getEvolutionStatus(data.shopId);
      return { ok: true as const, status };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });

/** Garante que a loja vinculada tenha um segredo de webhook persistido.
 * Nunca devolve ausência: o RPC serializa o get-or-create no banco. `shopId`
 * permite preparar o webhook antes do CAS que publica uma instância nova. */
export async function ensureShopWebhookSecret(instance: string, shopId?: string): Promise<string> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let shopQuery = supabaseAdmin.from("shops").select("id, whatsapp_instance_name");
  shopQuery = shopId
    ? shopQuery.eq("id", shopId)
    : shopQuery.eq("whatsapp_instance_name", instance);
  const { data: shop, error: shopError } = await shopQuery.maybeSingle();
  if (shopError) throw new Error("evolution_webhook_shop_lookup_failed");
  if (!shop) throw new Error("evolution_webhook_shop_not_found");
  const resolved = shop as { id: string; whatsapp_instance_name?: string | null };
  if (shopId && resolved.whatsapp_instance_name && resolved.whatsapp_instance_name !== instance) {
    throw new Error("evolution_webhook_instance_mismatch");
  }

  const { data: secret, error: secretError } = await supabaseAdmin.rpc(
    "get_or_create_evolution_webhook_secret" as never,
    { _shop_id: resolved.id } as never,
  );
  if (secretError) {
    if ((secretError as { code?: string }).code === "P0002") {
      throw new Error("evolution_webhook_shop_not_found");
    }
    throw new Error("evolution_webhook_secret_persist_failed");
  }
  const persistedSecret = secret as unknown;
  if (typeof persistedSecret !== "string" || persistedSecret.length < 16) {
    throw new Error("evolution_webhook_secret_persist_failed");
  }
  return persistedSecret;
}

export const evolutionConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    // Único fluxo permitido sem vínculo: o nome é derivado no servidor pelo hub.
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true);
    if (!access.ok) return { ok: false as const, error: access.error };
    try {
      const hub = await import("@/lib/quest/whatsapp.server");
      let status = await hub.createEvolutionInstance(data.shopId, context.userId);
      if (status.state !== "CONNECTED" && !status.qrCode) {
        status = await hub.refreshEvolutionQr(data.shopId, context.userId);
      }
      const qr: EvolutionQr = status.qrCode ? { base64: status.qrCode } : {};
      return {
        ok: true as const,
        instanceName: status.instanceName,
        state: status.state,
        qr,
      };
    } catch (e) {
      const message = (e as Error).message;
      if (isPermissionError(message)) {
        return {
          ok: false as const,
          error: "A chave Evolution atual não tem permissão para preparar a instância desta loja.",
        };
      }
      return { ok: false as const, error: message };
    }
  });

export const evolutionLogout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true, true);
    if (!access.ok) return { ok: false as const, error: access.error };
    try {
      const { disconnectEvolution } = await import("@/lib/quest/whatsapp.server");
      const status = await disconnectEvolution(data.shopId, context.userId);
      return { ok: true as const, status };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  });

type EvoContact = { id?: string; remoteJid?: string; pushName?: string; profilePicUrl?: string };
type EvoMessageRow = {
  key?: { id?: string; remoteJid?: string; fromMe?: boolean };
  pushName?: string;
  messageTimestamp?: number | string;
  message?: Record<string, unknown>;
  status?: string;
};

function phoneOf(jid?: string | null): string | null {
  if (!jid) return null;
  if (jid.includes("@g.us") || jid.includes("broadcast") || jid.includes("@lid")) return null;
  return jid.split("@")[0]?.replace(/\D/g, "") || null;
}

function bodyOf(m: Record<string, unknown> | undefined): {
  body: string | null;
  media_type: string | null;
  media_url: string | null;
} {
  if (!m) return { body: null, media_type: null, media_url: null };
  const cast = m as {
    conversation?: string;
    extendedTextMessage?: { text?: string };
    imageMessage?: { caption?: string; url?: string };
    videoMessage?: { caption?: string; url?: string };
    audioMessage?: { url?: string };
    documentMessage?: { fileName?: string; url?: string };
    stickerMessage?: { url?: string };
  };
  if (cast.conversation) return { body: cast.conversation, media_type: null, media_url: null };
  if (cast.extendedTextMessage?.text)
    return { body: cast.extendedTextMessage.text, media_type: null, media_url: null };
  if (cast.imageMessage)
    return {
      body: cast.imageMessage.caption ?? "[imagem]",
      media_type: "image",
      media_url: cast.imageMessage.url ?? null,
    };
  if (cast.videoMessage)
    return {
      body: cast.videoMessage.caption ?? "[vídeo]",
      media_type: "video",
      media_url: cast.videoMessage.url ?? null,
    };
  if (cast.audioMessage)
    return { body: "[áudio]", media_type: "audio", media_url: cast.audioMessage.url ?? null };
  if (cast.documentMessage)
    return {
      body: cast.documentMessage.fileName ?? "[documento]",
      media_type: "document",
      media_url: cast.documentMessage.url ?? null,
    };
  if (cast.stickerMessage)
    return { body: "[sticker]", media_type: "sticker", media_url: cast.stickerMessage.url ?? null };
  return { body: null, media_type: null, media_url: null };
}

/**
 * Sincronização retroativa: busca contatos+mensagens da Evolution e popula a inbox.
 * Idempotente (upsert por shop_id+phone e shop_id+external_id).
 */
export const evolutionSyncHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true, true);
    if (!access.ok) return { ok: false as const, error: "Sem acesso a esta shop." };
    const instanceName = access.instanceName!;

    const { findContacts, findMessages, setWebhook, buildWebhookUrl, findWebhook } =
      await import("./evolution.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const syncErrors: string[] = [];

    let webhookOk = false;
    try {
      const w = (await findWebhook(instanceName)) as { enabled?: boolean };
      webhookOk = !!w?.enabled;
    } catch {
      webhookOk = false;
    }
    if (!webhookOk) {
      try {
        const secret = await ensureShopWebhookSecret(instanceName, data.shopId);
        await setWebhook(instanceName, buildWebhookUrl(instanceName), {
          Authorization: `Bearer ${secret}`,
        });
        webhookOk = true;
      } catch (e) {
        logger.warn("[syncHistory] setWebhook falhou:", (e as Error).message);
        syncErrors.push("webhook");
      }
    }

    let contactsUpserted = 0;
    try {
      const raw = await findContacts(instanceName);
      const list: EvoContact[] = Array.isArray(raw)
        ? (raw as EvoContact[])
        : ((raw as { records?: EvoContact[] })?.records ?? []);
      // De-dupe por phone e batch upsert
      const byPhone = new Map<
        string,
        { shop_id: string; phone: string; contact_name: string | null }
      >();
      for (const c of list) {
        const phone = phoneOf(c.remoteJid ?? c.id);
        if (!phone) continue;
        byPhone.set(phone, { shop_id: data.shopId, phone, contact_name: c.pushName ?? null });
      }
      const rows = Array.from(byPhone.values());
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const { error, count } = await supabaseAdmin
          .from("whatsapp_conversations")
          .upsert(chunk, { onConflict: "shop_id,phone", ignoreDuplicates: false, count: "exact" });
        if (error) {
          logger.error("[syncHistory] batch upsert contatos:", error.message);
          syncErrors.push("contacts_persistence");
        } else contactsUpserted += count ?? chunk.length;
      }
    } catch (e) {
      logger.error("[syncHistory] findContacts:", (e as Error).message);
      syncErrors.push("contacts_provider");
    }

    let messagesInserted = 0;
    let messagesDebug = "";
    try {
      const raw = await findMessages(instanceName);
      const list: EvoMessageRow[] = Array.isArray(raw)
        ? (raw as EvoMessageRow[])
        : ((raw as { records?: EvoMessageRow[] })?.records ??
          (raw as { messages?: { records?: EvoMessageRow[] } })?.messages?.records ??
          (raw as { messages?: EvoMessageRow[] })?.messages ??
          []);
      const topKeys =
        raw && typeof raw === "object" ? Object.keys(raw as object).join(",") : typeof raw;
      messagesDebug = `raw_type=${Array.isArray(raw) ? "array" : typeof raw} keys=${topKeys} parsed=${list.length}`;

      // Pré-carrega todas as conversas dessa shop (phone -> id) — evita N round-trips
      const convByPhone = new Map<string, string>();
      const { data: existingConvs } = await supabaseAdmin
        .from("whatsapp_conversations")
        .select("id, phone")
        .eq("shop_id", data.shopId);
      for (const c of (existingConvs ?? []) as Array<{ id: string; phone: string }>) {
        convByPhone.set(c.phone, c.id);
      }

      // Mantém só as 1000 mensagens mais recentes (evita timeout do Worker)
      const sorted = [...list].sort((a, b) => {
        const ta = Number(a.messageTimestamp ?? 0);
        const tb = Number(b.messageTimestamp ?? 0);
        return tb - ta;
      });
      const capped = sorted.slice(0, 1000);

      type MsgRow = {
        conversation_id: string;
        shop_id: string;
        direction: string;
        body: string | null;
        media_type: string | null;
        media_url: string | null;
        external_id: string;
        status: string;
        created_at?: string;
      };
      const rows: MsgRow[] = [];
      for (const m of capped) {
        const phone = phoneOf(m.key?.remoteJid);
        if (!phone) continue;
        const convId = convByPhone.get(phone);
        if (!convId) continue;
        const { body, media_type, media_url } = bodyOf(m.message);
        const direction = m.key?.fromMe ? "outbound" : "inbound";
        const externalId = m.key?.id ?? null;
        if (!externalId) continue;
        const tsRaw = m.messageTimestamp;
        const createdAt =
          typeof tsRaw === "number"
            ? new Date(tsRaw * 1000).toISOString()
            : typeof tsRaw === "string" && tsRaw
              ? new Date(Number(tsRaw) * 1000).toISOString()
              : undefined;
        rows.push({
          conversation_id: convId,
          shop_id: data.shopId,
          direction,
          body,
          media_type,
          media_url,
          external_id: externalId,
          status: direction === "outbound" ? "sent" : "delivered",
          ...(createdAt ? { created_at: createdAt } : {}),
        });
      }
      messagesDebug = `parsed=${list.length} insertable=${rows.length}`;

      // Batch upsert em chunks de 200
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const { error, count } = await supabaseAdmin.from("whatsapp_messages").upsert(chunk, {
          onConflict: "shop_id,external_id",
          ignoreDuplicates: true,
          count: "exact",
        });
        if (error) {
          messagesDebug += ` upsertErr=${error.message}`;
          logger.error("[syncHistory] batch upsert msgs:", error.message);
          syncErrors.push("messages_persistence");
        } else {
          messagesInserted += count ?? chunk.length;
        }
      }
    } catch (e) {
      messagesDebug = `error: ${(e as Error).message}`;
      logger.error("[syncHistory] findMessages:", (e as Error).message);
      syncErrors.push("messages_provider");
    }

    if (syncErrors.length > 0) {
      return {
        ok: false as const,
        error: `Sincronização parcial (${Array.from(new Set(syncErrors)).join(", ")}).`,
        webhookOk,
        contactsUpserted,
        messagesInserted,
        messagesDebug,
      };
    }

    return {
      ok: true as const,
      webhookOk,
      contactsUpserted,
      messagesInserted,
      messagesDebug,
    };
  });
