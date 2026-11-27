/**
 * Assistente "Configure sua loja" (/configurar): grava, em poucos cliques, o
 * mínimo para a loja receber agendamentos (horário, serviços, quem atende).
 *
 * Tudo roda com a sessão do dono (RLS): as políticas de `business_hours`,
 * `services`, `professionals` e `professional_services` continuam sendo a
 * autoridade, inclusive o limite de profissionais do plano. Antes de gravar,
 * confere que quem chama é o DONO da loja (o assistente é do dono).
 */
import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { modeloExpediente } from "@/lib/expediente-modelos";

const uuid = z.string().uuid();

type Ctx = { supabase: SupabaseClient<Database>; userId: string };

async function exigirDono(ctx: Ctx, shopId: string): Promise<void> {
  const { data, error } = await ctx.supabase
    .from("shops")
    .select("id, owner_id")
    .eq("id", shopId)
    // Só loja do motor do Brizu (o mesmo que as RPCs do assistente exigem).
    .eq("business_type", MOTOR_DE_AGENDA)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir a loja.");
  if (!data || (data as { owner_id: string }).owner_id !== ctx.userId) {
    throw new Error("Só o dono da loja pode usar o assistente.");
  }
}

/** Passo 1: grava os 7 dias a partir de um modelo pronto. */
export const aplicarModeloExpediente = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: uuid, modelo: z.string().min(1).max(40) }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx: Ctx = { supabase: context.supabase, userId: context.userId };
    await exigirDono(ctx, data.shopId);
    const modelo = modeloExpediente(data.modelo);
    if (!modelo) throw new Error("Modelo de horário desconhecido.");
    const linhas = modelo.dias.map((d) => ({ shop_id: data.shopId, ...d }));
    const { error } = await ctx.supabase
      .from("business_hours")
      .upsert(linhas, { onConflict: "shop_id,weekday" });
    if (error) throw new Error("Não foi possível salvar o horário. Tente de novo.");
    return { ok: true as const };
  });

const servicoSchema = z.object({
  nome: z.string().trim().min(2).max(80),
  duracao: z.number().int().min(5).max(720),
  preco: z.number().min(0).max(100_000),
});

/**
 * Passo 2: cria os serviços marcados. A RPC `brizu_assistente_servicos` faz
 * tudo numa transação com lock por loja: dois cliques ou duas abas não
 * duplicam serviço (nome repetido é pulado).
 */
export const criarServicosIniciais = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shopId: uuid, servicos: z.array(servicoSchema).min(1).max(30) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: criados, error } = await context.supabase.rpc(
      "brizu_assistente_servicos" as never,
      { _shop_id: data.shopId, _servicos: data.servicos } as never,
    );
    if (error) {
      throw new Error(
        error.code === "42501"
          ? "Só o dono da loja pode usar o assistente."
          : "Não foi possível criar os serviços. Tente de novo.",
      );
    }
    return { ok: true as const, criados: Number(criados ?? 0) };
  });

/**
 * Passo 3: quem atende. A RPC `brizu_assistente_equipe` (transação com lock por
 * loja) cria o dono como profissional uma única vez, as outras pessoas sem
 * acesso ao sistema, e liga todos os profissionais ativos a todos os serviços
 * ativos. O limite de profissionais do plano é aplicado pelo RLS dentro da
 * mesma transação; quem não coube volta em `nao_criados`. Se no fim não houver
 * nenhum vínculo serviço-profissional, o passo FALHA (a loja não ficaria pronta).
 */
export const montarEquipeInicial = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shopId: uuid,
        euAtendo: z.boolean(),
        nomeDono: z.string().trim().min(2).max(80),
        outros: z.array(z.string().trim().min(2).max(80)).max(10),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc(
      "brizu_assistente_equipe" as never,
      {
        _shop_id: data.shopId,
        _eu_atendo: data.euAtendo,
        _nome_dono: data.nomeDono,
        _outros: data.outros,
      } as never,
    );
    if (error) {
      throw new Error(
        error.code === "42501"
          ? "Só o dono da loja pode usar o assistente."
          : error.message.includes("equipe_sem_servico_agendavel")
            ? "Ninguém ficou ligado aos serviços. Confira se há serviços ativos e se o plano permite mais pessoas."
            : "Não foi possível salvar a equipe. Tente de novo.",
      );
    }
    const resultado = (r ?? {}) as { nao_criados?: string[]; vinculos?: number };
    const avisos = (resultado.nao_criados ?? []).map(
      (nome) =>
        `Não deu para adicionar "${nome}": o plano atual atingiu o limite de profissionais.`,
    );
    return { ok: true as const, avisos };
  });

/**
 * Último passo: liga o agendamento online E a vitrine SÓ se a loja estiver
 * pronta. A RPC `brizu_assistente_publicar` confere (shop_ready_for_bookings)
 * e grava na MESMA transação, com a loja travada: nada muda entre conferir e
 * publicar. Faltando algo, não publica e devolve a lista para a tela.
 */
export const ligarAgendamentoOnline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc(
      "brizu_assistente_publicar" as never,
      { _shop_id: data.shopId } as never,
    );
    if (error) {
      throw new Error(
        error.code === "42501"
          ? "Só o dono da loja pode usar o assistente."
          : "Não foi possível ligar o agendamento online.",
      );
    }
    const resultado = (r ?? {}) as { ligado?: boolean; faltando?: string[] };
    return resultado.ligado
      ? { ligado: true as const, faltando: [] as string[] }
      : { ligado: false as const, faltando: resultado.faltando ?? [] };
  });
