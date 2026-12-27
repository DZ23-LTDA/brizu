import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuthOuSuporte } from "@/integrations/supabase/auth-middleware";
import { requireConfirmacao } from "@/lib/conta/confirmacao";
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
  .middleware([requireSupabaseAuthOuSuporte])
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
    const { instanciaDaLoja } = await import("@/lib/atendimento/instancia-da-loja.server");

    // Busca configurações dos provedores no integration_hub
    const { data: providers, error: provErr } = await supabase
      .from("integration_providers")
      .select("id, provider, kind, enabled, phone_ownership_verified_at")
      .eq("shop_id", data.shopId)
      .eq("kind", "whatsapp");

    if (provErr) throw provErr;

    // `config` não sai pela API (linhas antigas guardam segredo nela): o servidor lê só o das linhas que a
    // sessão enxerga, e a resposta abaixo leva apenas os campos públicos
    const configs = new Map<string, unknown>();
    if (providers?.length) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: linhas, error: erroDoConfig } = await supabaseAdmin
        .from("integration_providers")
        .select("id, config")
        .eq("shop_id", data.shopId)
        .in(
          "id",
          providers.map((p) => p.id),
        );
      if (erroDoConfig) throw erroDoConfig;
      for (const linha of linhas ?? []) configs.set(linha.id, linha.config);
    }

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
      instanceName: instanciaDaLoja(data.shopId, shop.whatsapp_instance_name),
      // `verify_token` existed in config in older rows. Return an explicit
      // public projection so no legacy secret ever reaches the browser.
      providers: (providers ?? []).map((provider) => ({
        provider: provider.provider,
        kind: provider.kind,
        enabled: provider.enabled,
        config: {
          phone_number_id: jsonString(configs.get(provider.id), "phone_number_id"),
          waba_id: jsonString(configs.get(provider.id), "waba_id"),
        },
        // B2: quando a Meta confirmou que o número é desta loja; nulo com número = a confirmar
        posseProvadaEm: provider.phone_ownership_verified_at ?? null,
        // o último aviso do testar (texto fixo do servidor, sem segredo): diz por que a posse caiu
        avisoDaConexao: jsonString(configs.get(provider.id), "error_message"),
      })),
    };
  });

export const switchWhatsAppProvider = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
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
    if (switchError) {
      if (switchError.message.includes("Meta phone ownership not verified"))
        throw new Error(
          "A Meta ainda não confirmou que o número é deste estabelecimento. Salve as credenciais da Meta de novo e depois troque.",
        );
      if (switchError.message.includes("Meta credentials are incomplete"))
        throw new Error("Salve as credenciais da Meta antes de trocar para ela.");
      throw new Error(switchError.message);
    }

    return { ok: true };
  });

export const updateMetaCredentials = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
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
    const { exigirPlanoEmDia } = await import("@/lib/loja/plano-em-dia.server");
    await exigirPlanoEmDia(data.shopId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1. Busca configuração atual para não sobrescrever segredos se vierem vazios
    const { data: existing, error: erroDaLeitura } = await supabaseAdmin
      .from("integration_providers")
      .select("id, updated_at, config, secret_refs, credentials_enc")
      .eq("shop_id", data.shopId)
      .eq("provider", "cloud_api")
      .eq("kind", "whatsapp")
      .maybeSingle();
    // falha de leitura não é "primeira configuração": não decide nada sem saber o que já está salvo
    if (erroDaLeitura) {
      throw new Error("Não foi possível ler a conexão da Meta agora. Tente de novo.");
    }

    const { decryptSecret, encryptSecret } = await import("@/lib/infra/secrets.server");
    // envelope salvo que não decifra (chave de segredos trocada ou perdida): para aqui, em vez de
    // regravar a linha sem aquele segredo e deixar a loja sem ele em silêncio
    const lerCifrado = async (chave: string) => {
      const envelope = jsonString(existing?.credentials_enc, chave);
      if (!envelope) return null;
      const valor = await decryptSecret(envelope).catch(() => null);
      if (!valor) {
        throw new Error(
          "Não foi possível ler as credenciais da Meta já salvas. Digite o Access Token e o App Secret de novo.",
        );
      }
      return valor;
    };
    // o token: o digitado, ou o salvo cifrado, ou o legado em texto puro de secret_refs (linha
    // anterior a este lote), que daqui em diante passa a ser gravado cifrado
    const accessToken =
      data.accessToken ||
      (await lerCifrado("accessToken")) ||
      jsonString(existing?.secret_refs, "access_token");
    const appSecret =
      data.appSecret ||
      (await lerCifrado("appSecret")) ||
      jsonString(existing?.secret_refs, "app_secret");
    const verifyToken =
      data.verifyToken ||
      jsonString(existing?.secret_refs, "verify_token") ||
      jsonString(existing?.config, "verify_token");
    if (!accessToken || !verifyToken) {
      throw new Error("Access Token e Verify Token são obrigatórios na primeira configuração.");
    }

    // ids sem espaço: o índice único e o webhook comparam o texto exato
    const phoneNumberId = data.phoneNumberId.trim();
    const wabaId = (data.wabaId?.trim() || jsonString(existing?.config, "waba_id") || "").trim();

    // B2: o número só é gravado depois de a Meta confirmar, com o token desta loja, que ele está no WABA
    const {
      provarPosseDoNumeroMeta,
      PosseDoNumeroNaoProvada,
      ehNumeroDeOutraLoja,
      ehLinhaDaLojaJaCriada,
      ondeEstaONumeroRepetido,
      textoDoNumeroRepetido,
    } = await import("@/lib/atendimento/posse-do-numero-meta.server");
    const prova = await provarPosseDoNumeroMeta({ phoneNumberId, wabaId, accessToken });
    // regra (a): salvar recusado não mexe na linha; o que falhou foi o que a dona digitou agora, e a
    // prova do trio que está salvo continua de pé (regras em posse-do-numero-meta.server.ts)
    if (!prova.ok) throw new PosseDoNumeroNaoProvada(prova.motivo);

    // o número de exibição (o webhook o usa como número da loja): o que a Meta devolveu agora; sem
    // ele, o anterior só se o número é o mesmo
    const displayAnterior = jsonString(existing?.config, "display_phone_number");
    const display =
      prova.displayPhoneNumber ??
      (jsonString(existing?.config, "phone_number_id") === phoneNumberId ? displayAnterior : null);
    const config = {
      phone_number_id: phoneNumberId,
      waba_id: prova.wabaId,
      ...(display ? { display_phone_number: display } : {}),
    };
    // segredos da Meta só cifrados (como o caminho REST); em secret_refs fica só o verify_token,
    // que não é credencial da conta da Meta (o webhook o compara no GET de verificação)
    const credentialsEnc: Record<string, string> = {
      accessToken: await encryptSecret(accessToken),
      ...(appSecret ? { appSecret: await encryptSecret(appSecret) } : {}),
    };

    // as outras chaves de secret_refs ficam; saem só os segredos da Meta, que agora vão cifrados
    const refsAntigos = { ...((existing?.secret_refs ?? {}) as Record<string, unknown>) };
    delete refsAntigos.access_token;
    delete refsAntigos.app_secret;
    const campos = {
      config,
      secret_refs: { ...refsAntigos, verify_token: verifyToken },
      credentials_enc: credentialsEnc,
      enabled: true,
      phone_ownership_verified_at: new Date().toISOString(),
      phone_ownership_waba_id: prova.wabaId,
      phone_ownership_verified_by: context.userId,
    };
    // a gravação só vale se a linha não mudou enquanto a Meta respondia (updated_at, renovado pelo
    // gatilho trg_integ_prov_updated): um salvar lento não desfaz uma remoção nem cobre outra aba
    let error: { code?: string; message: string } | null;
    if (existing) {
      const filtro = supabaseAdmin
        .from("integration_providers")
        .update(campos)
        .eq("id", existing.id);
      const resposta = await (
        existing.updated_at === null
          ? filtro.is("updated_at", null)
          : filtro.eq("updated_at", existing.updated_at)
      ).select("id");
      error = resposta.error;
      if (!error && (resposta.data ?? []).length === 0) {
        throw new Error(
          "A conexão com a Meta mudou enquanto a conferência rodava. Nada foi gravado: tente de novo.",
        );
      }
    } else {
      ({ error } = await supabaseAdmin
        .from("integration_providers")
        .insert({ shop_id: data.shopId, provider: "cloud_api", kind: "whatsapp", ...campos }));
    }

    const tenteDeNovo =
      "A conexão com a Meta mudou enquanto a conferência rodava. Nada foi gravado: tente de novo.";
    // número repetido: relê as linhas desta loja e diz onde ele está (duplo clique, outra conexão
    // desta loja, outra empresa, ou não deu para conferir), sem mostrar nada de outra loja
    if (ehNumeroDeOutraLoja(error)) {
      const onde = await ondeEstaONumeroRepetido(
        supabaseAdmin,
        data.shopId,
        phoneNumberId,
        existing?.id ?? null,
      );
      throw new Error(textoDoNumeroRepetido(onde, tenteDeNovo));
    }
    // outra aba criou a linha da Meta desta loja enquanto a Meta respondia
    if (ehLinhaDaLojaJaCriada(error)) throw new Error(tenteDeNovo);
    if (error) throw error;

    return { ok: true };
  });
