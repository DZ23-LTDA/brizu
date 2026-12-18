import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const SwitchProviderSchema = z.object({
  shopId: z.string().uuid(),
  provider: z.enum(["meta", "evolution"]),
});

/**
 * Lê um campo string de uma coluna `jsonb`. O tipo gerado é `Json`, que pode ser
 * escalar, array ou null — indexar direto exigia `any` e aceitaria silenciosamente
 * um formato inesperado.
 */
function jsonString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : undefined;
}

export const getWhatsAppStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ shopId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    // Só a gestão da loja (dono, admin, gerente: is_shop_manager). A recepção
    // perdeu a tela /admin/whatsapp e não lê o estado da conexão, o provedor
    // nem o nome da instância por aqui; as conversas seguem por outro caminho.
    const { data: isManager, error: managerError } = await supabase.rpc("is_shop_manager", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (managerError || isManager !== true) throw new Error("forbidden");

    // Busca status da loja e provedor ativo
    const { data: shop, error: shopErr } = await supabase
      .from("shops")
      .select("whatsapp_status, active_whatsapp_provider, whatsapp_instance_name")
      .eq("id", data.shopId)
      .single();

    if (shopErr) throw shopErr;

    // Busca configurações dos provedores no integration_hub
    const { data: providers, error: provErr } = await supabase
      .from("integration_providers")
      .select("provider, kind, enabled, config")
      .eq("shop_id", data.shopId)
      .eq("kind", "whatsapp");

    if (provErr) throw provErr;

    let liveStatus: "connected" | "connecting" | "disconnected" | null = null;
    if (shop.active_whatsapp_provider === "evolution") {
      try {
        const { getEvolutionStatus } = await import("@/lib/atendimento/whatsapp.server");
        const live = await getEvolutionStatus(data.shopId);
        liveStatus =
          live.state === "CONNECTED"
            ? "connected"
            : live.state === "QR_PENDING"
              ? "connecting"
              : "disconnected";
      } catch {
        // A failed provider probe must never leave a stale green status in the UI.
        liveStatus = "disconnected";
      }
    }

    return {
      status: liveStatus ?? shop.whatsapp_status,
      activeProvider: shop.active_whatsapp_provider as "meta" | "evolution",
      instanceName: shop.whatsapp_instance_name,
      // `verify_token` existed in config in older rows. Return an explicit
      // public projection so no legacy secret ever reaches the browser.
      providers: (providers ?? []).map((provider) => ({
        provider: provider.provider,
        kind: provider.kind,
        enabled: provider.enabled,
        config: {
          phone_number_id: jsonString(provider.config, "phone_number_id"),
          waba_id: jsonString(provider.config, "waba_id"),
        },
      })),
    };
  });

export const switchWhatsAppProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => SwitchProviderSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    const { data: isOwner, error: ownerError } = await supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: userId,
    });
    if (ownerError || isOwner !== true) {
      throw new Error("forbidden: only the shop owner can switch WhatsApp providers");
    }

    // A RPC faz troca + auditoria na mesma transação e valida a configuração
    // mínima da Meta antes de alterar o roteamento.
    const { data: currentShop } = await supabase
      .from("shops")
      .select("active_whatsapp_provider")
      .eq("id", data.shopId)
      .single();

    if (currentShop?.active_whatsapp_provider === data.provider) {
      return { ok: true, message: "Provedor já está ativo" };
    }

    const { error: switchError } = await supabase.rpc("switch_whatsapp_provider", {
      _shop_id: data.shopId,
      _provider: data.provider,
    });
    if (switchError) throw new Error(switchError.message);

    return { ok: true };
  });

export const updateMetaCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      shopId: z.string().uuid(),
      phoneNumberId: z.string().min(5),
      wabaId: z.string().min(5).optional().or(z.literal("")),
      accessToken: z.string().min(10).optional().or(z.literal("")),
      verifyToken: z.string().min(5).optional().or(z.literal("")),
      appSecret: z.string().min(8).optional().or(z.literal("")),
    }),
  )
  .handler(async ({ data, context }) => {
    /*
     * P0-WA-META: esta função gravava as credenciais do WhatsApp Cloud API com
     * `supabaseAdmin` (service role, ignora RLS) usando o `shopId` que o cliente
     * mandou, sem nenhuma checagem de vínculo. A RLS de `integration_providers`
     * é owner-only, e o service role servia exatamente para pular a única
     * barreira que existia. O `shop_id` de qualquer loja é público via
     * `marketplace_shops`, então bastava um usuário autenticado qualquer —
     * inclusive um cliente final vindo do agendamento público — mandar o UUID de
     * outra loja para sobrescrever o `phone_number_id` e o `access_token` dela:
     * derruba o WhatsApp da vítima e redireciona o canal de mensagens.
     *
     * A checagem de dono vem antes de qualquer leitura ou escrita, no mesmo
     * padrão já usado em campaigns.functions.ts.
     */
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (ownerErr || isOwner !== true) {
      throw new Error("forbidden: only shop owners can change WhatsApp credentials");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1. Busca configuração atual para não sobrescrever segredos se vierem vazios
    const { data: existing } = await supabaseAdmin
      .from("integration_providers")
      .select("config, secret_refs")
      .eq("shop_id", data.shopId)
      .eq("provider", "cloud_api")
      .maybeSingle();

    const accessToken = data.accessToken || jsonString(existing?.secret_refs, "access_token");
    const verifyToken =
      data.verifyToken ||
      jsonString(existing?.secret_refs, "verify_token") ||
      jsonString(existing?.config, "verify_token");
    if (!accessToken || !verifyToken) {
      throw new Error("Access Token e Verify Token são obrigatórios na primeira configuração.");
    }

    const config = {
      phone_number_id: data.phoneNumberId,
      waba_id: data.wabaId || jsonString(existing?.config, "waba_id"),
    };

    const secretRefs = {
      access_token: accessToken,
      verify_token: verifyToken,
      app_secret: data.appSecret || jsonString(existing?.secret_refs, "app_secret"),
    };

    const { error } = await supabaseAdmin.from("integration_providers").upsert(
      {
        shop_id: data.shopId,
        provider: "cloud_api",
        kind: "whatsapp",
        config,
        secret_refs: secretRefs,
        enabled: true,
      },
      { onConflict: "shop_id,provider,kind" },
    );

    if (error) throw error;

    return { ok: true };
  });
