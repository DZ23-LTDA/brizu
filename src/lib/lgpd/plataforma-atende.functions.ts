/**
 * A plataforma responde o Pedido LGPD quando ninguém da gestão do estabelecimento consegue entrar (migração
 * 20261124003480). Só super_admin com segundo fator. Quem decide se falta gestão é o banco, com tudo travado; aqui só se
 * confere a entrada. Não usa as funções da tela do estabelecimento, que não pedem segundo fator.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { drenarFila, type StorageDosArquivos } from "@/lib/lgpd/arquivos-lgpd.server";
import { FALHA_PEDIDO, PALAVRA_DE_CONFIRMACAO, SEM_PERMISSAO } from "@/lib/lgpd/pedidos.functions";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

const contagem = z.number().int().nonnegative();
const aberto = z.object({
  situacao: z.literal("aberto"),
  cliente: z.string().nullable(),
  final_do_telefone: z.string(),
  origem: z.enum(["titular", "conta_excluida", "balcao", "telefone"]),
  conferencia: z.enum(["pessoalmente", "pelo_telefone", "documento"]).nullable(),
  /** a gestão mudou ou foi bloqueada depois do pedido: pede justificativa */
  gestao_mudou_depois: z.boolean(),
  outras_fichas: contagem,
  atendidos: contagem,
  horarios_sem_nome: contagem,
});
const semAcao = z.object({ situacao: z.enum(["gestao_com_acesso", "ja_respondido"]) });
export type PedidoAbertoPelaPlataforma = z.infer<typeof aberto>;

const texto = z.string().trim().min(10).max(500);
const pedido = z.object({ pedidoId: z.string().uuid() });
const resposta = z.discriminatedUnion("acao", [
  pedido.extend({
    acao: z.literal("apagar"),
    confirmacao: z.literal(PALAVRA_DE_CONFIRMACAO),
    conferencia: z.literal("documento").optional(),
    justificativa: texto.optional(),
  }),
  pedido.extend({
    acao: z.literal("recusar"),
    motivo: texto,
    justificativa: texto.optional(),
  }),
]);
const RESPOSTAS = ["anonimizado", "recusado", "ja_respondido", "gestao_com_acesso"] as const;
export type RespostaDaPlataforma = (typeof RESPOSTAS)[number];

/** Erro do banco vira mensagem amigável; o log leva só o código. */
function falhar(onde: string, codigo: string | undefined): never {
  logger.error(`[lgpd-plataforma] ${onde} falhou`, { codigo });
  throw new Error(codigo === "42501" ? SEM_PERMISSAO : FALHA_PEDIDO);
}

/** Mostra quem pediu, para conferir. Só sem gestão com acesso, e abrir fica na auditoria. */
export const abrirPedidoLgpdNaPlataforma = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => pedido.parse(d))
  .handler(
    async ({ data, context }): Promise<PedidoAbertoPelaPlataforma | z.infer<typeof semAcao>> => {
      await assertSuperAdmin(context);
      const { data: r, error } = await supabaseAdmin.rpc("lgpd_plataforma_abrir_pedido", {
        _ator_id: context.userId,
        _pedido_id: data.pedidoId,
      });
      if (error) falhar("abrir", error.code);
      const lido = z.union([aberto, semAcao]).safeParse(r);
      if (!lido.success) throw new Error(FALHA_PEDIDO);
      return lido.data;
    },
  );

export const responderPedidoLgpdNaPlataforma = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => resposta.parse(d))
  .handler(async ({ data, context }): Promise<RespostaDaPlataforma> => {
    await assertSuperAdmin(context);
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_plataforma_atender", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
      _acao: data.acao,
      _conferencia: data.acao === "apagar" ? data.conferencia : undefined,
      _motivo: data.acao === "recusar" ? data.motivo : undefined,
      _justificativa: data.justificativa,
    });
    if (error) falhar(data.acao, error.code);
    const situacao = RESPOSTAS.find((s) => s === r);
    if (!situacao) throw new Error(FALHA_PEDIDO);
    if (situacao === "anonimizado")
      await drenarFila(
        (fn, args) => supabaseAdmin.rpc(fn as never, args as never),
        supabaseAdmin.storage as unknown as StorageDosArquivos,
      );
    return situacao;
  });

const campo = z.enum(["nome", "telefone", "email", "aniversario", "outro"]);
const correcaoAberta = z.object({
  situacao: z.literal("aberto"),
  cliente: z.string().nullable(),
  final_do_telefone: z.string(),
  /** pedido da página ainda sem conferência: a plataforma confere pelo documento */
  falta_conferir: z.boolean(),
  gestao_mudou_depois: z.boolean(),
  avisada_que_segue_aberto: z.boolean(),
  campos: z.array(
    z.object({
      campo,
      situacao: z.enum(["pode", "corrigido", "sem_valor", "com_conta", "da_gestao"]),
      hoje: z.string().nullable(),
      pedido: z.string().nullable(),
    }),
  ),
});
export type CorrecaoNaPlataforma = z.infer<typeof correcaoAberta>;

const resultadoDaCorrecao = z.discriminatedUnion("situacao", [
  z.object({
    situacao: z.literal("aberto"),
    contato: z.object({
      nome: z.string(),
      whatsapp: z.string().nullable(),
      telefone: z.string().nullable(),
    }),
  }),
  z.object({ situacao: z.enum(["corrigido", "atendido", "ja_respondido", "gestao_com_acesso"]) }),
]);
export type ResultadoDaCorrecao = z.infer<typeof resultadoDaCorrecao>;

export const abrirCorrecaoNaPlataforma = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => pedido.parse(d))
  .handler(async ({ data, context }): Promise<CorrecaoNaPlataforma | z.infer<typeof semAcao>> => {
    await assertSuperAdmin(context);
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_plataforma_abrir_correcao", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
    });
    if (error) falhar("abrir correção", error.code);
    const lido = z.union([correcaoAberta, semAcao]).safeParse(r);
    if (!lido.success) throw new Error(FALHA_PEDIDO);
    return lido.data;
  });

/** Sem `campo`: nada a corrigir agora; a pessoa é avisada de que o pedido segue aberto, e volta o contato do estabelecimento. */
export const corrigirNaPlataforma = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    pedido
      .extend({
        campo: campo.optional(),
        conferencia: z.literal("documento").optional(),
        justificativa: texto.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<ResultadoDaCorrecao> => {
    await assertSuperAdmin(context);
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_plataforma_corrigir", {
      _ator_id: context.userId,
      _pedido_id: data.pedidoId,
      _campo: data.campo,
      _conferencia: data.conferencia,
      _justificativa: data.justificativa,
    });
    if (error) falhar("corrigir", error.code);
    const lido = resultadoDaCorrecao.safeParse(r);
    if (!lido.success) throw new Error(FALHA_PEDIDO);
    // dentro do horário a mensagem sai agora; fora dele, a rotina manda depois
    if (lido.data.situacao === "atendido" || lido.data.situacao === "aberto") {
      const { enviarAvisosDeCorrecao } = await import("@/lib/lgpd/aviso-de-correcao.server");
      // poucos: quem clicou não espera a fila inteira
      await enviarAvisosDeCorrecao((fn, args) => supabaseAdmin.rpc(fn as never, args as never), 3);
    }
    return lido.data;
  });

const semEntrega = z.array(
  z.object({
    id: z.string(),
    loja: z.string(),
    pedido_em: z.string(),
    aviso: z.enum(["corrigido", "aberto"]),
  }),
);
export type AvisoSemEntrega = z.infer<typeof semEntrega>[number];

export const listarAvisosDeCorrecaoSemEntrega = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AvisoSemEntrega[]> => {
    await assertSuperAdmin(context);
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_avisos_de_correcao_sem_entrega", {
      _ator_id: context.userId,
    });
    if (error) falhar("avisos sem entrega", error.code);
    const lido = semEntrega.safeParse(r);
    if (!lido.success) throw new Error(FALHA_PEDIDO);
    return lido.data;
  });
