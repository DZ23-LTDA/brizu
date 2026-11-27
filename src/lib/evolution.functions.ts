import {
  extractBody,
  extractPhone,
  telefoneDoContato,
  type EvolutionMessageContent,
} from "@/lib/evolution-message-parse";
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
  .validator((d: unknown) => ShopSchema.parse(d))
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
  .validator((d: unknown) => ShopSchema.parse(d))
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
  .validator((d: unknown) => ShopSchema.parse(d))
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

type EvoContact = {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
  pushName?: string;
  profilePicUrl?: string;
};
type EvoMessageRow = {
  key?: { id?: string; remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
  pushName?: string;
  messageTimestamp?: number | string;
  message?: Record<string, unknown>;
  status?: string;
};

/**
 * Sincronização retroativa: busca contatos+mensagens da Evolution e popula a inbox.
 * Idempotente (upsert por shop_id+phone e shop_id+external_id).
 */
export const evolutionSyncHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => ShopSchema.parse(d))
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
        // contato @lid: telefone em remoteJidAlt ou id (mesma regra das mensagens)
        const phone = telefoneDoContato(c);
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
    // Contagens estruturadas da importação de mensagens (a tela mostra a parcialidade)
    const importacao = {
      processadas: 0,
      naoProcessadas: 0,
      semTelefone: 0,
      semConversa: 0,
      semId: 0,
    };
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
      const { data: existingConvs, error: erroConversas } = await supabaseAdmin
        .from("whatsapp_conversations")
        .select("id, phone")
        .eq("shop_id", data.shopId);
      // Sem as conversas não há onde gravar: toda mensagem cairia em "sem conversa"
      // e a sincronização pareceria concluída com zero mensagens.
      if (erroConversas) throw new Error(`conversations_read: ${erroConversas.message}`);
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
      let semTelefone = 0;
      let semConversa = 0;
      let semId = 0;
      for (const m of capped) {
        // Cada mensagem descartada cai em UMA causa, na ordem: sem id (não dá
        // para gravar sem duplicar), sem telefone (grupo, broadcast, @lid sem
        // alternativo), sem conversa.
        const externalId = m.key?.id ?? null;
        if (!externalId) {
          semId += 1;
          continue;
        }
        const phone = extractPhone(m.key);
        if (!phone) {
          semTelefone += 1;
          continue;
        }
        const convId = convByPhone.get(phone);
        if (!convId) {
          semConversa += 1;
          continue;
        }
        const { body, media_type, media_url } = extractBody(
          m.message as EvolutionMessageContent | undefined,
        );
        const direction = m.key?.fromMe ? "outbound" : "inbound";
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
      importacao.processadas = capped.length;
      importacao.naoProcessadas = list.length - capped.length;
      importacao.semTelefone = semTelefone;
      importacao.semConversa = semConversa;
      importacao.semId = semId;
      if (semTelefone > 0 || semConversa > 0 || semId > 0) {
        logger.warn("[syncHistory] mensagens não importadas", {
          shopId: data.shopId,
          semTelefone,
          semConversa,
          semId,
        });
      }
      // os contadores valem só para as processadas (as mais recentes, até o limite);
      // as demais ficam em nao_processadas = sincronização parcial
      messagesDebug = `parsed=${list.length} processadas=${capped.length} nao_processadas=${list.length - capped.length} insertable=${rows.length} sem_telefone=${semTelefone} sem_conversa=${semConversa} sem_id=${semId}`;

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
      syncErrors.push(
        (e as Error).message.startsWith("conversations_read")
          ? "conversations_read"
          : "messages_provider",
      );
    }

    if (syncErrors.length > 0) {
      return {
        ok: false as const,
        error: `Sincronização parcial (${Array.from(new Set(syncErrors)).join(", ")}).`,
        webhookOk,
        contactsUpserted,
        messagesInserted,
        messagesDebug,
        importacao,
      };
    }

    return {
      ok: true as const,
      webhookOk,
      contactsUpserted,
      messagesInserted,
      messagesDebug,
      importacao,
      // parcial: mensagens antigas além do limite não foram importadas
      // parcial: alguma mensagem não foi importada (limite, sem telefone, sem conversa ou sem id)
      parcial:
        importacao.naoProcessadas +
          importacao.semTelefone +
          importacao.semConversa +
          importacao.semId >
        0,
    };
  });
