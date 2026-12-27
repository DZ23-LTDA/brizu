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
import { linhasDoModelo, modeloExpediente } from "@/lib/agenda/expediente/expediente-modelos";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";

const uuid = z.string().uuid();

type Ctx = { supabase: SupabaseClient<Database>; userId: string };

export const AVISO_MODO_DE_LEITURA = AVISO_CONTA_SO_LEITURA;
export const AVISO_SESSAO_EXPIRADA = "Sua sessão expirou. Entre de novo para continuar.";
export const AVISO_SO_O_DONO = "Só o dono do estabelecimento pode usar o assistente.";

/**
 * Texto do erro de uma função do assistente para a tela. O middleware de
 * sessão recusa o token vencido ANTES da função, com "Unauthorized: …" em
 * inglês; a tela diz para entrar de novo (Codex, rodada 1).
 */
export function textoDoErroDoAssistente(e: unknown): string {
  const texto =
    e instanceof Error
      ? e.message
      : typeof e === "object" &&
          e !== null &&
          typeof (e as { message?: unknown }).message === "string"
        ? (e as { message: string }).message
        : typeof e === "string"
          ? e
          : "";
  if (texto.startsWith("Unauthorized")) return AVISO_SESSAO_EXPIRADA;
  return texto || "Não foi possível concluir. Tente de novo.";
}

/**
 * Mensagem para a tela a partir do erro do banco. O 42501 cobre casos
 * diferentes: loja sem escrita (teste encerrado ou assinatura inativa) também
 * é barrada pela RLS da trava `dz23_write_gate` com 42501, e antes virava "Só
 * o dono da loja", deixando a dona presa no assistente sem saber por quê.
 * Casa marcadores estáveis (nome da política, exceções das RPCs), nunca a
 * prosa do banco, que muda com o idioma (`lc_messages`) e a versão.
 */
export function mensagemDoAssistente(
  error: { code?: string; message?: string },
  padrao: string,
): string {
  const texto = error.message ?? "";
  // sessão primeiro: sem login a trava também recusa, e o problema é entrar de novo
  if (texto.includes("nao_autenticado") || error.code === "PGRST301") return AVISO_SESSAO_EXPIRADA;
  if (texto.includes("plano_sem_escrita") || texto.includes("dz23_write_gate"))
    return AVISO_MODO_DE_LEITURA;
  if (texto.includes("equipe_sem_servico_agendavel"))
    return "Ninguém ficou ligado aos serviços. Confira se há serviços ativos e se o plano permite mais pessoas.";
  // "só o dono" só pelo marcador da RPC: outro 42501 (outra política, GRANT
  // faltando) não é falta de dono e cai na mensagem do passo
  if (texto.includes("so_o_dono")) return AVISO_SO_O_DONO;
  return padrao;
}

async function exigirDono(ctx: Ctx, shopId: string): Promise<void> {
  const { data, error } = await ctx.supabase
    .from("shops")
    .select("id, owner_id")
    .eq("id", shopId)
    // Só loja do motor do Brizu (o mesmo que as RPCs do assistente exigem).
    .eq("business_type", MOTOR_DE_AGENDA)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir o estabelecimento.");
  if (!data || (data as { owner_id: string }).owner_id !== ctx.userId) {
    throw new Error(AVISO_SO_O_DONO);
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
    const linhas = linhasDoModelo(data.shopId, modelo);
    const { error } = await ctx.supabase
      .from("business_hours")
      .upsert(linhas, { onConflict: "shop_id,weekday" });
    if (error) {
      // a RLS de business_hours recusa loja sem escrita com um 42501 sem nome de
      // política: confere a regra de escrita para dar o aviso certo (Codex, rodada 4)
      if (error.code === "42501") {
        const { data: podeEscrever } = await ctx.supabase.rpc("dz23_can_write", {
          _shop_id: data.shopId,
        });
        if (podeEscrever === false) throw new Error(AVISO_MODO_DE_LEITURA);
      }
      throw new Error(
        mensagemDoAssistente(error, "Não foi possível salvar o horário. Tente de novo."),
      );
    }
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
    const { data: criados, error } = await context.supabase.rpc("brizu_assistente_servicos", {
      _shop_id: data.shopId,
      _servicos: data.servicos,
    });
    if (error) {
      throw new Error(
        mensagemDoAssistente(error, "Não foi possível criar os serviços. Tente de novo."),
      );
    }
    return { ok: true as const, criados: Number(criados ?? 0) };
  });

/**
 * Passo 3: quem atende. A RPC `brizu_assistente_equipe` (transação com lock por
 * loja) cria o dono como profissional uma única vez, as outras pessoas sem
 * acesso ao sistema, e liga todos os profissionais ativos a todos os serviços
 * ativos. O limite de profissionais do plano é aplicado pelo banco dentro da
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
    const { data: r, error } = await context.supabase.rpc("brizu_assistente_equipe", {
      _shop_id: data.shopId,
      _eu_atendo: data.euAtendo,
      _nome_dono: data.nomeDono,
      _outros: data.outros,
    });
    if (error) {
      throw new Error(
        mensagemDoAssistente(error, "Não foi possível salvar a equipe. Tente de novo."),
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
    const { data: r, error } = await context.supabase.rpc("brizu_assistente_publicar", {
      _shop_id: data.shopId,
    });
    if (error) {
      throw new Error(mensagemDoAssistente(error, "Não foi possível ligar o agendamento online."));
    }
    const resultado = (r ?? {}) as { ligado?: boolean; faltando?: string[] };
    return resultado.ligado
      ? { ligado: true as const, faltando: [] as string[] }
      : { ligado: false as const, faltando: resultado.faltando ?? [] };
  });
