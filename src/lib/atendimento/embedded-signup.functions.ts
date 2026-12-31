/**
 * Server fns do Cadastro Incorporado da Meta (Embedded Signup).
 *
 * - getMetaEmbeddedSignupConfig (GET): devolve ao navegador a config PÚBLICA do
 *   app da plataforma (App ID, Config ID, versão da Graph) para montar o SDK da
 *   Meta. Nada secreto: o App ID e o Config ID aparecem no SDK de qualquer jeito.
 * - finalizarMetaEmbeddedSignup (POST): recebe o `code` de uso único e o
 *   phone_number_id / waba_id que a Meta devolveu ao navegador, troca o code pelo
 *   token do negócio no SERVIDOR, inscreve o app nos webhooks da WABA, prova a
 *   posse do número (reusando provarPosseDoNumeroMeta) e grava a conexão pelo
 *   mesmo helper do caminho manual. Coexistência é o padrão (não registra o
 *   número); o token nunca volta ao navegador nem entra em log.
 *
 * Só o dono da loja conecta (is_shop_primary_owner), como no caminho manual.
 */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuthOuSuporte } from "@/integrations/supabase/auth-middleware";
import { requireConfirmacao } from "@/lib/conta/confirmacao";
import { z } from "zod";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import {
  FalhaNoCadastroIncorporado,
  GRAPH_VERSION_PADRAO,
  graphBaseDaVersao,
  inscreverAppNoWaba,
  registrarNumeroCloud,
  trocarCodePorToken,
  type ConfigDaPlataformaMeta,
} from "@/lib/atendimento/embedded-signup.server";

const ID_DA_META = /^\d{5,64}$/;

export const getMetaEmbeddedSignupConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((data: unknown) => z.object({ shopId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    // só a gestão da loja vê a tela do WhatsApp; a config pública segue o mesmo gate
    const { data: isManager, error } = await context.supabase.rpc("is_shop_manager", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (error || isManager !== true) throw new Error("forbidden");

    const appId = lerAmbiente("META_APP_ID") ?? "";
    const configId = lerAmbiente("META_CONFIG_ID") ?? "";
    const graphVersion = lerAmbiente("META_GRAPH_VERSION") || GRAPH_VERSION_PADRAO;
    // só anuncia disponível com App ID E Config ID: sem os dois o SDK não abre o fluxo
    return { configurado: Boolean(appId && configId), appId, configId, graphVersion };
  });

export const finalizarMetaEmbeddedSignup = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
  .validator(
    z.object({
      shopId: z.string().uuid(),
      // o code de uso único que o SDK da Meta devolve ao navegador
      code: z.string().min(1).max(4096),
      phoneNumberId: z.string().regex(ID_DA_META),
      wabaId: z.string().regex(ID_DA_META),
      // coexistência é o padrão; true = Cloud API puro (registra o número, exige PIN)
      registrarNumero: z.boolean().optional(),
      // PIN de 2 passos do número (só no caminho Cloud API puro)
      pin: z
        .string()
        .regex(/^\d{6}$/)
        .optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    // só o dono conecta (grava credencial), como updateMetaCredentials
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (ownerErr || isOwner !== true) {
      throw new Error("forbidden: only shop owners can connect WhatsApp");
    }
    const { exigirPlanoEmDia } = await import("@/lib/loja/plano-em-dia.server");
    await exigirPlanoEmDia(data.shopId);

    // config pública + secret institucional do app da plataforma (client_id/secret)
    const appId = lerAmbiente("META_APP_ID") ?? "";
    const appSecret = lerAmbiente("META_APP_SECRET") ?? "";
    if (!appId || !appSecret) throw new FalhaNoCadastroIncorporado("config_ausente");
    const config: ConfigDaPlataformaMeta = {
      appId,
      appSecret,
      graphBase: graphBaseDaVersao(lerAmbiente("META_GRAPH_VERSION")),
    };

    // 1. troca o code pelo token do negócio da dona (no servidor; nunca volta ao navegador)
    const token = await trocarCodePorToken(config, data.code);
    if (!token.ok) throw new FalhaNoCadastroIncorporado(token.motivo);
    const businessToken = token.businessToken;

    // 2. inscreve o app da plataforma nos webhooks da WABA (sem isso, nada chega)
    const inscricao = await inscreverAppNoWaba(config, data.wabaId, businessToken);
    if (!inscricao.ok) throw new FalhaNoCadastroIncorporado(inscricao.motivo);

    // 3. prova de posse + número de exibição, com o MESMO token (reusa o caminho B2)
    const { provarPosseDoNumeroMeta, PosseDoNumeroNaoProvada } =
      await import("@/lib/atendimento/posse-do-numero-meta.server");
    const prova = await provarPosseDoNumeroMeta({
      phoneNumberId: data.phoneNumberId,
      wabaId: data.wabaId,
      accessToken: businessToken,
    });
    if (!prova.ok) throw new PosseDoNumeroNaoProvada(prova.motivo);

    // 4. register SÓ no Cloud API puro; coexistência (padrão) pula e mantém o app do celular
    const coexistencia = data.registrarNumero !== true;
    if (!coexistencia) {
      if (!data.pin) throw new FalhaNoCadastroIncorporado("registro_falhou");
      const registro = await registrarNumeroCloud(
        config,
        data.phoneNumberId,
        businessToken,
        data.pin,
      );
      if (!registro.ok) throw new FalhaNoCadastroIncorporado(registro.motivo);
    }

    // 5. grava a conexão pelo helper compartilhado. SEM verify_token por linha
    // (o webhook da plataforma assina com META_APP_SECRET institucional) e SEM
    // appSecret por linha (idem): a linha fica no modelo de app único.
    const { encryptSecret } = await import("@/lib/infra/secrets.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing, error: erroLeitura } = await supabaseAdmin
      .from("integration_providers")
      .select("id, updated_at")
      .eq("shop_id", data.shopId)
      .eq("provider", "cloud_api")
      .eq("kind", "whatsapp")
      .maybeSingle();
    if (erroLeitura) {
      throw new Error("Não foi possível ler a conexão da Meta agora. Tente de novo.");
    }

    const config_jsonb = {
      phone_number_id: data.phoneNumberId,
      waba_id: prova.wabaId,
      ...(prova.displayPhoneNumber ? { display_phone_number: prova.displayPhoneNumber } : {}),
    };
    const campos = {
      config: config_jsonb,
      credentials_enc: { accessToken: await encryptSecret(businessToken) },
      enabled: true,
      phone_ownership_verified_at: new Date().toISOString(),
      phone_ownership_waba_id: prova.wabaId,
      phone_ownership_verified_by: context.userId,
    };
    const { persistirConexaoMetaCloud } =
      await import("@/lib/atendimento/persistir-conexao-meta.server");
    await persistirConexaoMetaCloud(supabaseAdmin, {
      shopId: data.shopId,
      phoneNumberId: data.phoneNumberId,
      existing: existing ?? null,
      campos,
    });

    return { ok: true as const, coexistencia };
  });
