/**
 * Server fns do Cadastro Incorporado da Meta (Embedded Signup).
 *
 * - getMetaEmbeddedSignupConfig (GET): devolve ao navegador a config PÚBLICA do
 *   app da plataforma (App ID, Config ID, versão da Graph) para montar o SDK da
 *   Meta. Nada secreto: o App ID e o Config ID aparecem no SDK de qualquer jeito.
 * - finalizarMetaEmbeddedSignup (POST): recebe o `code` de uso único e o
 *   phone_number_id / waba_id que a Meta devolveu ao navegador, troca o code pelo
 *   token do negócio no SERVIDOR, prova a posse do número (reusando
 *   provarPosseDoNumeroMeta), inscreve o app nos webhooks da WABA e só então grava
 *   a conexão pelo mesmo helper do caminho manual. A gravação é o PASSO FINAL — a
 *   linha ativa só é sobrescrita depois de a inscrição ter sucesso, então uma
 *   reconexão cuja inscrição falhe não derruba a conexão que já funcionava. O
 *   token nunca volta ao navegador nem entra em log.
 *
 * ESCOPO (decisão de 2026-12-31): só a COEXISTÊNCIA — o número segue no WhatsApp
 * Business do celular e passa a receber também pelo Brizu. O modo "Cloud API puro"
 * (migrar o número para fora do celular com POST /{phone_number_id}/register) foi
 * DEIXADO DE FORA de propósito: esse passo é um efeito externo irreversível na
 * Meta e NÃO é atômico com a gravação local — ativá-lo sem compensação/
 * reconciliação de verdade (desfazer ou gravar em estado pendente) deixaria o
 * número migrado sem linha, ou a linha sobrescrita sem o número registrado. Ele
 * volta como frente própria, com essa proteção, quando/se for exposto na tela.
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
    // só anuncia disponível com App ID, Config ID E o segredo do app: sem o secret
    // o POST recusaria no fim (config_ausente), depois de a dona já ter gasto o
    // `code` de uso único. O booleano só indica a PRESENÇA do secret; o valor dele
    // nunca é devolvido (App ID e Config ID já são públicos pelo SDK).
    const configurado = Boolean(appId && configId && lerAmbiente("META_APP_SECRET"));
    return { configurado, appId, configId, graphVersion };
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
    }),
  )
  .handler(async ({ data, context }) => {
    // só o dono conecta (grava credencial), como updateMetaCredentials
    const { data: isOwner, error: ownerErr } = await context.supabase.rpc("is_shop_primary_owner", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (ownerErr || isOwner !== true) {
      // prefixo "forbidden" é o contrato que o cliente reconhece e traduz para a
      // tela (mesmo padrão de updateMetaCredentials/switchWhatsAppProvider)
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

    // 2. prova de posse + número de exibição, com o token do negócio (reusa o
    // caminho B2). Ainda sem nenhum efeito externo de escrita: um número que não
    // confere para aqui, sem deixar nada pela metade na Meta.
    const { provarPosseDoNumeroMeta, PosseDoNumeroNaoProvada } =
      await import("@/lib/atendimento/posse-do-numero-meta.server");
    const prova = await provarPosseDoNumeroMeta({
      phoneNumberId: data.phoneNumberId,
      wabaId: data.wabaId,
      accessToken: businessToken,
    });
    if (!prova.ok) throw new PosseDoNumeroNaoProvada(prova.motivo);

    // 3. liga o recebimento ANTES de gravar: a linha ativa só é sobrescrita
    // depois da inscrição confirmada, então uma reconexão cuja inscrição falhe
    // NÃO derruba a conexão que já funcionava — a gravação nem chega a rodar.
    // subscribed_apps é idempotente (reconectar não duplica nada). Usa a WABA
    // PROVADA (prova.wabaId), a mesma que será gravada, e não a crua do navegador
    // — inscrição e linha ficam sempre na mesma conta.
    const inscricao = await inscreverAppNoWaba(config, prova.wabaId, businessToken);
    if (!inscricao.ok) throw new FalhaNoCadastroIncorporado(inscricao.motivo);

    // 4. grava a conexão por ÚLTIMO, depois da inscrição: a linha ativa só é
    // sobrescrita quando o efeito externo já teve sucesso. A colisão de número
    // (23505) e a corrida de concorrência param aqui, com o update atômico. SEM
    // verify_token nem appSecret por linha (o webhook da plataforma assina com o
    // META_APP_SECRET institucional): a linha fica no modelo de app único. O único
    // resíduo — app inscrito numa WABA da própria dona sem linha, se a gravação
    // falhar por colisão — é inofensivo (o webhook descarta o que não tem linha
    // única) e reconectar regrava.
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
      // modelo de app único: sem segredo por linha. Zera para objeto vazio (a
      // coluna é NOT NULL) um secret_refs antigo — o verify_token do caminho
      // BYOC — numa reconexão, para a linha não virar híbrida. O webhook da
      // plataforma não lê esse campo.
      secret_refs: {},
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

    return { ok: true as const };
  });
