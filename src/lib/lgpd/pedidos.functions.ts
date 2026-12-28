/**
 * Pedidos do titular às lojas (LGPD art. 18, VI): pedir que a loja apague os
 * dados dela sobre a pessoa, com prazo de 15 dias. Regras nas migrações
 * supabase/migrations/20261124002610_brizu_lgpd_pedidos_do_titular.sql e
 * 20261124002620_brizu_lgpd_anonimizar_ficha.sql (a loja atende anonimizando).
 * O pedido de correção (art. 18, III) vem da 20261124003567.
 *
 *  - Quem pede, cancela ou responde é SEMPRE a conta do JWT (context.userId);
 *    a função do banco confere a ficha (titular) ou a gestão da loja (equipe).
 *  - As funções do banco só rodam com service_role.
 *  - A loja atende anonimizando a ficha (irreversível: o servidor também exige
 *    a palavra ANONIMIZAR digitada) ou recusa com motivo.
 *  - Log só com o código do erro, nunca nome, motivo ou ficha.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sessaoVeDesde } from "@/lib/conta/aparelho-a-confirmar.server";
import { drenarFila, type StorageDosArquivos } from "@/lib/lgpd/arquivos-lgpd.server";
import { logger } from "@/lib/infra/logger";
import type { Conferencia } from "@/lib/lgpd/conferencia";
import {
  FICHA_COM_CONTA,
  NUMERO_DE_OUTRA_FICHA,
  camposDaCorrecao,
  oQueSePede,
  type CampoDaCorrecao,
  type TipoPedivel,
} from "@/lib/lgpd/correcao";
import { MENSAGEM_TELEFONE_INVALIDO } from "@/lib/comum/phone";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

/** encerrado: a ficha foi apagada ou passou a outra conta com o pedido aberto. */
type SituacaoDoPedido =
  | "aberto"
  | "recusado"
  | "cancelado"
  | "anonimizado"
  | "atendido"
  | "encerrado";

export type PedidoResumo = {
  id: string;
  situacao: SituacaoDoPedido;
  pedido_em: string;
  prazo_em: string;
  respondido_em: string | null;
  motivo_recusa: string | null;
  /** Respondido pela plataforma, sem ninguém da gestão com acesso (20261124003480). */
  pela_plataforma: boolean;
};

/** Os pedidos da ficha, o mais recente primeiro (o mesmo histórico da exportação). */
export type LojaDoTitular = {
  /** null: a ficha (ou a loja) deixou de existir; os pedidos ficam visíveis. */
  ficha_id: string | null;
  loja: string;
  sem_cadastro: boolean;
  pedidos: PedidoResumo[];
};

/**
 * titular: pedido feito no app; conta_excluida: aberto sozinho quando a conta foi apagada; balcao: registrado pela gestão;
 * telefone: feito na página /lgpd com o número confirmado (20261124003392).
 */
type OrigemDoPedido = "titular" | "conta_excluida" | "balcao" | "telefone";

export type PedidoDaLoja = PedidoResumo & {
  ficha_id: string | null;
  cliente: string | null;
  tipo: TipoPedivel;
  /** o que a pessoa marcou como errado; null: não é pedido de correção */
  campos: CampoDaCorrecao[] | null;
  origem: OrigemDoPedido;
  /** como a pessoa foi conferida; null: ainda não foi, ou o pedido é de quem tem conta */
  conferencia: Conferencia | null;
  /** só no pedido aberto: outras fichas com o mesmo número e pessoas que esta ficha agenda */
  outras_fichas: number;
  atendidos: number;
  /** Horários futuros dessas pessoas, que perdem o nome quando a ficha é apagada. */
  horarios_sem_nome: number;
  plataforma_justificativa: string | null;
};

type PedidoNaPlataforma = {
  id: string;
  loja: string;
  situacao: SituacaoDoPedido;
  pedido_em: string;
  prazo_em: string;
  idade_dias: number;
  atrasado: boolean;
  vencido: boolean;
  /** Último aviso de prazo entregue a alguém da gestão; null: nenhum chegou. */
  ultimo_aviso_em: string | null;
  /** Ninguém da gestão consegue entrar: a plataforma pode responder. */
  sem_gestao: boolean;
  tipo: TipoPedivel;
  origem: OrigemDoPedido;
};

/** Lista da loja: até 500 (abertos primeiro, pelo prazo) e o total da loja. */
type PedidosDaLoja = { total: number; pedidos: PedidoDaLoja[] };

/** Plataforma: contagens de TODOS os abertos e até 500 deles. */
export type PedidosNaPlataforma = {
  abertos: number;
  atrasados: number;
  vencidos: number;
  pedidos: PedidoNaPlataforma[];
};

type ResultadoDoPedido =
  | { resultado: "criado"; id: string; prazoEm: string }
  | { resultado: "ja_aberto"; prazoEm: string }
  | { resultado: "limite" }
  | { resultado: "confirme_o_aparelho" };

type ResultadoDaAnonimizacao = "anonimizado" | "ja_respondido" | "aparelho_sem_confirmacao";

export const FALHA_PEDIDO = "Não conseguimos registrar agora. Tente de novo em instantes.";
export const SEM_PERMISSAO = "Você não tem permissão para isso.";
const MOTIVO_INVALIDO = "Escreva o motivo da recusa (de 10 a 500 caracteres).";

type ErroDoBanco = { code?: string; message?: string } | null;

/** Erro do banco vira mensagem amigável; o log leva só o código. */
function falhar(onde: string, erro: ErroDoBanco): never {
  logger.error(`[lgpd-pedidos] ${onde} falhou`, { codigo: erro?.code });
  if (erro?.code === "42501") throw new Error(SEM_PERMISSAO);
  // 22023 só significa "motivo inválido" na recusa
  if (erro?.code === "22023" && onde === "recusar") throw new Error(MOTIVO_INVALIDO);
  throw new Error(FALHA_PEDIDO);
}

function numero(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** Objeto com a lista "pedidos": fora do formato é erro (nunca "fila vazia"). */
function objetoComPedidos(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(FALHA_PEDIDO);
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.pedidos)) throw new Error(FALHA_PEDIDO);
  return o;
}

const SITUACOES = new Set([
  "aberto",
  "recusado",
  "cancelado",
  "anonimizado",
  "atendido",
  "encerrado",
]);
function situacaoValida(v: unknown): v is SituacaoDoPedido {
  return typeof v === "string" && SITUACOES.has(v);
}

/** Lista de pedidos estrita: situação desconhecida é erro, nunca some da tela. */
function pedidosEstritos<T extends { situacao: unknown }>(dado: unknown): T[] {
  if (!Array.isArray(dado)) throw new Error(FALHA_PEDIDO);
  for (const p of dado as unknown[]) {
    if (typeof p !== "object" || p === null) throw new Error(FALHA_PEDIDO);
    if (!situacaoValida((p as { situacao?: unknown }).situacao)) throw new Error(FALHA_PEDIDO);
  }
  return dado as T[];
}

const ORIGENS = new Set(["titular", "conta_excluida", "balcao", "telefone"]);
const TIPOS = new Set(["exclusao_na_loja", "correcao"]);
/** Toda linha com a origem e o tipo conhecidos; fora disso é erro: correção lida como exclusão apagaria os dados. */
function comOrigemETipo<T extends { origem: unknown; tipo: unknown }>(lista: T[]): T[] {
  for (const p of lista)
    if (
      typeof p.origem !== "string" ||
      !ORIGENS.has(p.origem) ||
      typeof p.tipo !== "string" ||
      !TIPOS.has(p.tipo)
    )
      throw new Error(FALHA_PEDIDO);
  return lista;
}

/** Lê a resposta de lgpd_pedir_exclusao_na_loja; formato inesperado lança. */
export function lerPedido(resposta: unknown): ResultadoDoPedido {
  const r = resposta as Record<string, unknown> | null;
  if (r && r.situacao === "limite") return { resultado: "limite" };
  if (r && r.situacao === "confirme_o_aparelho") return { resultado: "confirme_o_aparelho" };
  if (r && r.situacao === "ja_aberto" && typeof r.prazo_em === "string") {
    return { resultado: "ja_aberto", prazoEm: r.prazo_em };
  }
  if (r && r.situacao === "criado" && typeof r.id === "string" && typeof r.prazo_em === "string") {
    return { resultado: "criado", id: r.id, prazoEm: r.prazo_em };
  }
  throw new Error(FALHA_PEDIDO);
}

const porFicha = z.object({ fichaId: z.string().uuid() });
const porPedido = z.object({ pedidoId: z.string().uuid() });
const porLoja = z.object({ shopId: z.string().uuid() });
const recusa = porPedido.extend({ motivo: z.string().trim().min(10).max(500) });
/** A palavra que a dona digita para confirmar: o servidor confere de novo. */
export const PALAVRA_DE_CONFIRMACAO = "ANONIMIZAR";
const anonimizacao = porPedido.extend({
  confirmacao: z.literal(PALAVRA_DE_CONFIRMACAO),
  // só no pedido que veio da página: o banco não deixa apagar sem isto
  conferencia: z.enum(["pessoalmente", "documento"]).optional(),
});
const noBalcao = porFicha.extend({
  conferencia: z.enum(["pessoalmente", "pelo_telefone", "documento"]),
  pedido: oQueSePede,
});
const correcao = porPedido.extend({
  // só o que mudou; o banco recusa campo que a pessoa não marcou
  valores: z
    .object({
      nome: z.string().trim().min(1).max(120).optional(),
      telefone: z.string().trim().min(8).max(20).optional(),
      email: z.string().trim().max(254).optional(),
      aniversario: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
    })
    .strict(),
  // só no pedido que veio da página
  conferencia: z.enum(["pessoalmente", "documento"]).optional(),
});
export type ValoresDaCorrecao = z.infer<typeof correcao>["valores"];
const correcaoAberta = z.union([
  z.object({ situacao: z.literal("ja_respondido") }),
  z.object({
    situacao: z.literal("aberto"),
    tem_conta: z.boolean(),
    // nulo: só marcou "outro"
    valores: z
      .object({
        nome: z.string().nullish(),
        telefone: z.string().nullish(),
        email: z.string().nullish(),
        aniversario: z.string().nullish(),
      })
      .nullable()
      .transform((v) => v ?? {}),
  }),
]);

/** Titular: cada loja onde tem ficha, com os pedidos feitos a ela. */
export const meusPedidosLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<LojaDoTitular[]> => {
    const { data, error } = await supabaseAdmin.rpc("lgpd_meus_pedidos", {
      _user_id: context.userId,
    });
    if (error) falhar("meus pedidos", error);
    if (!Array.isArray(data)) throw new Error(FALHA_PEDIDO);
    const lojas = (data as unknown[]).map((item) => {
      // item fora do formato é erro: nunca vira "cadastro apagado" por engano
      if (typeof item !== "object" || item === null) throw new Error(FALHA_PEDIDO);
      const l = item as LojaDoTitular;
      if (typeof l.loja !== "string") throw new Error(FALHA_PEDIDO);
      if (l.ficha_id !== null && typeof l.ficha_id !== "string") throw new Error(FALHA_PEDIDO);
      return {
        ...l,
        sem_cadastro: l.sem_cadastro === true || l.ficha_id === null,
        pedidos: pedidosEstritos<PedidoResumo>(l.pedidos),
      };
    });
    // aparelho a confirmar: só as fichas que ele enxerga, com os pedidos feitos depois da entrada
    const desde = await sessaoVeDesde(context.supabase);
    if (desde === null) return lojas;
    const fichas = await context.supabase.rpc("brizu_minhas_fichas");
    if (fichas.error) falhar("fichas do aparelho", fichas.error);
    const visiveis = new Set((fichas.data ?? []).map((f) => f.id));
    return lojas
      .filter((l) => l.ficha_id !== null && visiveis.has(l.ficha_id))
      .map((l) => ({
        ...l,
        pedidos: l.pedidos.filter((p) => Date.parse(p.pedido_em) >= Date.parse(desde)),
      }));
  });

/** Titular: pede à loja da ficha que apague os dados dela. */
export const pedirExclusaoNaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porFicha.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoDoPedido> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_pedir_exclusao_na_loja", {
      _user_id: context.userId,
      _client_id: data.fichaId,
      _sessao: String(context.claims.session_id ?? ""),
    });
    if (error) falhar("pedir", error);
    return lerPedido(r);
  });

/** Dona, admin ou gerente da loja da ficha: registra o pedido de quem pediu no balcão. */
export const registrarPedidoNoBalcao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => noBalcao.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoDoPedido> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_registrar_pedido_no_balcao", {
      _ator_id: context.userId,
      _client_id: data.fichaId,
      _conferencia: data.conferencia,
      _tipo: data.pedido.tipo,
      _campos: data.pedido.tipo === "correcao" ? data.pedido.campos : undefined,
    });
    if (error) falhar("registrar no balcão", error);
    return lerPedido(r);
  });

/** Titular: desiste do próprio pedido enquanto está aberto. */
export const cancelarPedidoLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porPedido.parse(d))
  .handler(async ({ data, context }): Promise<SituacaoDoPedido> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_cancelar_pedido", {
      _user_id: context.userId,
      _pedido_id: data.pedidoId,
    });
    if (error) falhar("cancelar", error);
    if (!situacaoValida(r)) throw new Error(FALHA_PEDIDO);
    return r;
  });

/** Dona, admin ou gerente: os pedidos da loja. */
export const listarPedidosLgpdDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porLoja.parse(d))
  .handler(async ({ data, context }): Promise<PedidosDaLoja> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_listar_pedidos_da_loja", {
      _ator_id: context.userId,
      _shop_id: data.shopId,
    });
    if (error) falhar("lista da loja", error);
    const o = objetoComPedidos(r);
    const pedidos = comOrigemETipo(pedidosEstritos<PedidoDaLoja>(o.pedidos));
    for (const p of pedidos)
      if (p.tipo === "correcao" && !camposDaCorrecao.safeParse(p.campos).success)
        throw new Error(FALHA_PEDIDO);
    return { total: Math.max(numero(o.total), pedidos.length), pedidos };
  });

/** Dona, admin ou gerente da loja do pedido: recusa com motivo ('ja_respondido' se não estava aberto). */
export const recusarPedidoLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => recusa.parse(d))
  .handler(async ({ data, context }): Promise<"recusado" | "ja_respondido"> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_recusar_pedido", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
      _motivo: data.motivo,
    });
    if (error) falhar("recusar", error);
    if (r !== "recusado" && r !== "ja_respondido") throw new Error(FALHA_PEDIDO);
    return r;
  });

/**
 * Dona, admin ou gerente da loja do pedido: atende anonimizando a ficha
 * ('ja_respondido' se o pedido não estava aberto). Depois, tira do Storage os
 * arquivos que estão na fila (desta ou de uma anonimização anterior que não
 * terminou); o que falhar fica para a próxima.
 */
export const anonimizarFichaLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => anonimizacao.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoDaAnonimizacao> => {
    if (data.conferencia) {
      const { data: c, error: erroConferencia } = await supabaseAdmin.rpc(
        "lgpd_registrar_conferencia",
        {
          _ator_id: context.userId,
          _pedido_id: data.pedidoId,
          _conferencia: data.conferencia,
        },
      );
      if (erroConferencia) falhar("conferência", erroConferencia);
      if (c === "ja_respondido") return c;
      if (c !== "registrada") throw new Error(FALHA_PEDIDO);
    }
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_anonimizar_ficha", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
    });
    if (error) falhar("anonimizar", error);
    const situacao = (r as { situacao?: unknown } | null)?.situacao;
    // o aparelho que pediu perdeu a confirmação: a ficha pode ser de outra pessoa (20261124003538)
    if (situacao === "aparelho_sem_confirmacao") return situacao;
    if (situacao !== "anonimizado" && situacao !== "ja_respondido") throw new Error(FALHA_PEDIDO);
    await drenarFila(
      (fn, args) => supabaseAdmin.rpc(fn as never, args as never),
      supabaseAdmin.storage as unknown as StorageDosArquivos,
    );
    return situacao;
  });

/** Dona, admin ou gerente: o que a ficha tem hoje, só nos campos que a pessoa marcou. */
export const abrirCorrecaoLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porPedido.parse(d))
  .handler(async ({ data, context }): Promise<z.infer<typeof correcaoAberta>> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_abrir_correcao", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
    });
    if (error) falhar("abrir a correção", error);
    const lido = correcaoAberta.safeParse(r);
    if (!lido.success) throw new Error(FALHA_PEDIDO);
    return lido.data;
  });

/** Dona, admin ou gerente: corrige os campos marcados e responde o pedido, tudo ou nada. */
export const atenderCorrecaoLgpd = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => correcao.parse(d))
  .handler(async ({ data, context }): Promise<"atendido" | "ja_respondido"> => {
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_atender_correcao", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
      _valores: data.valores,
      _conferencia: data.conferencia,
    });
    if (error?.message === "ficha_com_conta") throw new Error(FICHA_COM_CONTA);
    if (error?.message === "telefone_ja_cadastrado") throw new Error(NUMERO_DE_OUTRA_FICHA);
    if (error?.message === "telefone_invalido") throw new Error(MENSAGEM_TELEFONE_INVALIDO);
    if (error) falhar("corrigir", error);
    if (r !== "atendido" && r !== "ja_respondido") throw new Error(FALHA_PEDIDO);
    return r;
  });

/** Plataforma (super_admin com segundo fator): todos os pedidos abertos. */
export const listarPedidosLgpdPlataforma = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PedidosNaPlataforma> => {
    await assertSuperAdmin(context);
    const { data, error } = await supabaseAdmin.rpc("lgpd_listar_pedidos_plataforma", {
      _ator_id: context.userId,
    });
    if (error) falhar("lista da plataforma", error);
    const o = objetoComPedidos(data);
    const pedidos = comOrigemETipo(pedidosEstritos<PedidoNaPlataforma>(o.pedidos));
    return {
      abertos: Math.max(numero(o.abertos), pedidos.length),
      atrasados: numero(o.atrasados),
      vencidos: numero(o.vencidos),
      pedidos,
    };
  });
