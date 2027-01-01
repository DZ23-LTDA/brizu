import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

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

/**
 * Campanhas (envio em massa) são da GESTÃO da loja: dono, admin ou gerente
 * (`is_shop_manager`). A recepção perdeu a tela /admin/mensagens e também é
 * recusada aqui, no servidor (a RLS de whatsapp_campaigns deixa qualquer
 * membro ler e criar rascunho). Falha de consulta = recusa.
 */
async function exigirGestaoDaLoja(
  supabase: SupabaseClient<Database>,
  shopId: string,
  userId: string,
): Promise<void> {
  const { data: isManager, error } = await supabase.rpc("is_shop_manager", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error || isManager !== true) {
    throw new Error("forbidden: only shop owners, admins or managers can manage campaigns");
  }
}

export const createCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { shopId: string; name: string; message: string }) => {
    if (!data.shopId || !data.name?.trim() || !data.message?.trim()) {
      throw new Error("Dados inválidos");
    }
    return data;
  })
  .handler(async ({ data, context }) => {
    await exigirGestaoDaLoja(context.supabase, data.shopId, context.userId);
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
  .validator((data: { shopId: string }) => data)
  .handler(async ({ data, context }) => {
    await exigirGestaoDaLoja(context.supabase, data.shopId, context.userId);
    const db: AnyDb = getLooseClient(context.supabase);
    const { data: rows, error } = await db
      .from("whatsapp_campaigns")
      .select("*, whatsapp_campaign_recipients(count)")
      .eq("shop_id", data.shopId)
      // quem recebeu outra divulgação há menos de 7 dias (20261124003484)
      .eq("whatsapp_campaign_recipients.status", "skipped")
      .eq("whatsapp_campaign_recipients.error", "divulgacao_ha_menos_de_7_dias")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const campanhas = (rows ?? []) as Array<{
      id: string;
      name: string;
      message: string;
      status: string;
      total_recipients: number;
      sent_count: number;
      failed_count: number;
      created_at: string;
      whatsapp_campaign_recipients?: Array<{ count: number }>;
    }>;
    return campanhas.map(({ whatsapp_campaign_recipients: contagem, ...c }) => ({
      ...c,
      puladas: contagem?.[0]?.count ?? 0,
    }));
  });

/** Recusas da RPC de disparo, em frase para a gestão da loja. */
function erroDoDisparo(mensagem: string): Error {
  if (mensagem.includes("campaign_not_found_or_forbidden")) {
    return new Error("forbidden: only shop owners, admins or managers can manage campaigns");
  }
  if (mensagem.includes("campaign_plan_access_restricted")) {
    return new Error("O plano do estabelecimento não permite disparar campanhas agora.");
  }
  if (mensagem.includes("campaign_status_not_startable")) {
    return new Error("Status atual não permite envio.");
  }
  // detalhe interno do banco fica no log, não vai ao navegador
  logger.error("[campaign] disparo recusado pelo banco", mensagem);
  return new Error("Não foi possível disparar a campanha agora. Tente de novo.");
}

/**
 * Quantos vão receber se a campanha for disparada agora (a mesma regra do
 * disparo), para a tela pedir confirmação antes do envio.
 */
export const contarPublicoDaCampanha = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((data: { shopId: string }) => data)
  .handler(async ({ data, context }) => {
    await exigirGestaoDaLoja(context.supabase, data.shopId, context.userId);
    const { data: linhas, error } = await context.supabase.rpc("brizu_campanha_publico", {
      _shop_id: data.shopId,
    });
    const linha = linhas?.[0];
    if (error || !linha) {
      logger.error("[campaign] contagem do público falhou", resumoDoErro(error));
      throw new Error("Não foi possível contar quem vai receber. Tente de novo.");
    }
    return { vaoReceber: linha.vao_receber, puladosRecentes: linha.pulados_recentes };
  });

/**
 * Dispara a campanha pela RPC do banco (`dz23_start_whatsapp_campaign`), que:
 * trava a campanha (FOR UPDATE), exige a gestão da loja e plano liberado,
 * grava SÓ os clientes com consentimento de marketing ativo (LGPD), sem
 * duplicar a lista (ON CONFLICT; repetir é seguro), e enfileira cada
 * destinatário pelo outbox. Disparar ENVIA: nada sai direto daqui, mas o
 * consumidor agendado do outbox entrega a fila em seguida (consentimento
 * conferido de novo na entrega, 20 por minuto por loja).
 */
export const startCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { campaignId: string }) => data)
  .handler(async ({ data, context }) => {
    const db: AnyDb = getLooseClient(context.supabase);

    // A leitura passa pela RLS (membro da loja): campanha de outra loja não
    // aparece e é recusada aqui.
    const { data: campaign, error: cErr } = await db
      .from("whatsapp_campaigns")
      .select("id, shop_id")
      .eq("id", data.campaignId)
      .single();
    if (cErr || !campaign) throw new Error("Campanha não encontrada");
    const c = campaign as { id: string; shop_id: string };

    // SECURITY: só a gestão da loja (dono, admin, gerente) dispara envio em
    // massa; a recepção e o profissional, não. A RPC confere de novo no banco.
    await exigirGestaoDaLoja(context.supabase, c.shop_id, context.userId);

    const { data: resultado, error: rpcErr } = await context.supabase.rpc(
      "dz23_start_whatsapp_campaign",
      { _campaign_id: c.id },
    );
    if (rpcErr) throw erroDoDisparo(rpcErr.message);
    const linha = (Array.isArray(resultado) ? resultado[0] : resultado) as
      | { queued_count?: number | null; should_process?: boolean | null }
      | null
      | undefined;
    return {
      queued: Number(linha?.queued_count ?? 0),
      // false = repetição: ninguém novo entrou na fila agora
      entrouAgora: linha?.should_process === true,
    };
  });
