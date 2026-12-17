/**
 * Prazos de retenção da LGPD (F4): por quanto tempo os dados que a lei manda
 * guardar ficam depois que a loja anonimiza a ficha. Regras na migração
 * supabase/migrations/20261124002780_brizu_lgpd_descarte_apos_prazo.sql.
 *
 *  - Só a dona da plataforma (super_admin com segundo fator) lê e define os
 *    prazos; o servidor confere e o banco confere de novo.
 *  - Nada é apagado enquanto a categoria não estiver "aprovado".
 *  - O texto ao titular e à loja só promete prazo aprovado: sem aprovação, o
 *    prazo lido é null e o texto diz que ainda está em definição.
 *  - Log só com o código do erro.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const CATEGORIAS_DE_PRAZO = ["registros_tecnicos", "pedidos_lgpd_encerrados"] as const;
export type CategoriaDePrazo = (typeof CATEGORIAS_DE_PRAZO)[number];
export type SituacaoDoPrazo = "proposto" | "aprovado";

export type PrazoDeRetencao = {
  categoria: CategoriaDePrazo;
  meses: number;
  situacao: SituacaoDoPrazo;
  aprovado_em: string | null;
  aprovado_por_email: string | null;
  atualizado_em: string | null;
};

export const MESES_MINIMO = 1;
export const MESES_MAXIMO = 240;

export const FALHA_PRAZO = "Não conseguimos ler ou salvar os prazos agora. Tente de novo.";
export const PRAZO_SEM_PERMISSAO = "Só a dona da plataforma pode ver e mudar os prazos.";
export const PRAZO_INVALIDO = `O prazo precisa ser um número inteiro de ${MESES_MINIMO} a ${MESES_MAXIMO} meses.`;

type ErroDoBanco = { code?: string; message?: string } | null;

function falhar(onde: string, erro: ErroDoBanco): never {
  logger.error(`[lgpd-prazos] ${onde} falhou`, { codigo: erro?.code });
  if (erro?.code === "42501") throw new Error(PRAZO_SEM_PERMISSAO);
  if (erro?.code === "22023") throw new Error(PRAZO_INVALIDO);
  throw new Error(FALHA_PRAZO);
}

function categoriaValida(v: unknown): v is CategoriaDePrazo {
  return typeof v === "string" && (CATEGORIAS_DE_PRAZO as readonly string[]).includes(v);
}

function mesesValidos(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= MESES_MINIMO && (v as number) <= MESES_MAXIMO;
}

function textoOuNulo(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** Uma linha de prazo do banco; fora do formato é erro, nunca prazo inventado. */
export function lerPrazo(v: unknown): PrazoDeRetencao {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(FALHA_PRAZO);
  const o = v as Record<string, unknown>;
  if (!categoriaValida(o.categoria) || !mesesValidos(o.meses)) throw new Error(FALHA_PRAZO);
  if (o.situacao !== "proposto" && o.situacao !== "aprovado") throw new Error(FALHA_PRAZO);
  const aprovadoEm = textoOuNulo(o.aprovado_em);
  // aprovado sem data não existe no banco (CHECK): se vier, a resposta está errada
  if (o.situacao === "aprovado" && aprovadoEm === null) throw new Error(FALHA_PRAZO);
  return {
    categoria: o.categoria,
    meses: o.meses,
    situacao: o.situacao,
    aprovado_em: aprovadoEm,
    aprovado_por_email: textoOuNulo(o.aprovado_por_email),
    atualizado_em: textoOuNulo(o.atualizado_em),
  };
}

/** O prazo aprovado em meses, ou null; qualquer outro valor é erro. */
export function lerPrazoAprovado(v: unknown): number | null {
  if (v === null) return null;
  if (!mesesValidos(v)) throw new Error(FALHA_PRAZO);
  return v;
}

/** Só a dona da plataforma: quem não é recebe a mensagem de sem permissão (mfa_required segue igual). */
async function exigirDona(context: Parameters<typeof assertSuperAdmin>[0]): Promise<void> {
  try {
    await assertSuperAdmin(context);
  } catch (e) {
    const mensagem = e instanceof Error ? e.message : "";
    if (mensagem === "mfa_required") throw e;
    if (mensagem.startsWith("Forbidden")) throw new Error(PRAZO_SEM_PERMISSAO);
    // falha ao conferir (banco, rede): não é "sem permissão"; o log leva só o tipo
    logger.error("[lgpd-prazos] conferir a dona falhou", {
      tipo: e instanceof Error ? e.name : typeof e,
    });
    throw new Error(FALHA_PRAZO);
  }
}

const definicao = z.object({
  categoria: z.enum(CATEGORIAS_DE_PRAZO),
  meses: z.number().int().min(MESES_MINIMO).max(MESES_MAXIMO),
  aprovar: z.boolean(),
});

/** Plataforma (super_admin com segundo fator): os prazos e a situação de cada um. */
export const listarPrazosDeRetencao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PrazoDeRetencao[]> => {
    await exigirDona(context);
    const { data, error } = await supabaseAdmin.rpc("lgpd_prazos_retencao", {
      _ator_id: context.userId,
    });
    if (error) falhar("ler prazos", error);
    if (!Array.isArray(data)) throw new Error(FALHA_PRAZO);
    return (data as unknown[]).map(lerPrazo);
  });

/**
 * Plataforma (super_admin com segundo fator): salva o prazo de uma categoria.
 * aprovar=true faz a rotina passar a apagar o que venceu; mudar o número sem
 * aprovar volta a categoria a "proposto" (a rotina para de apagar).
 */
export const definirPrazoDeRetencao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => definicao.parse(d))
  .handler(async ({ data, context }): Promise<PrazoDeRetencao> => {
    await exigirDona(context);
    const { data: r, error } = await supabaseAdmin.rpc("lgpd_definir_prazo_retencao", {
      _ator_id: context.userId,
      _categoria: data.categoria,
      _meses: data.meses,
      _aprovar: data.aprovar,
    });
    if (error) falhar("definir prazo", error);
    return lerPrazo(r);
  });

/**
 * Qualquer conta logada: o prazo APROVADO dos registros técnicos (só
 * configuração, sem dado pessoal), para o texto ao titular e à loja.
 */
export const prazoDosRegistrosTecnicos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async (): Promise<number | null> => {
    const { data, error } = await supabaseAdmin.rpc("lgpd_prazo_aprovado", {
      _categoria: "registros_tecnicos",
    });
    if (error) falhar("prazo aprovado", error);
    return lerPrazoAprovado(data);
  });
