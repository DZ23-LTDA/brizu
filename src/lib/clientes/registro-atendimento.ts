/**
 * Registro técnico do atendimento (o que foi feito, produtos com lote e validade, área, parâmetros) e o retorno
 * recomendado. O registro é imutável: corrigir é gravar outro com o motivo, e a lista traz a cadeia inteira.
 * As regras de quem grava e quem lê estão no banco (`brizu_registro_*`); aqui só se lê a resposta com contrato
 * e se confere o que cabe conferir antes de enviar.
 */
import { z } from "zod";

export const MAX_PRODUTOS = 20;

export type ProdutoDoRegistro = { nome: string; lote?: string; validade?: string };

export type EntradaDoRegistro = {
  feito: string;
  produtos: ProdutoDoRegistro[];
  area?: string;
  parametros?: string;
  observacao?: string;
  retornoEm?: string;
  retornoMotivo?: string;
};

/** Confere antes de enviar (o banco confere de novo): devolve o código da recusa, ou `null` se está bom. */
export function conferirRegistro(e: EntradaDoRegistro): string | null {
  const feito = e.feito.trim();
  if (feito.length < 3 || feito.length > 500) return "REGISTRO_FEITO_INVALIDO";
  if (
    (e.area ?? "").length > 120 ||
    (e.parametros ?? "").length > 300 ||
    (e.observacao ?? "").length > 1000
  ) {
    return "REGISTRO_INVALIDO";
  }
  if (e.produtos.length > MAX_PRODUTOS) return "PRODUTOS_INVALIDOS";
  for (const p of e.produtos) {
    if (p.nome.trim().length < 1 || p.nome.length > 80) return "PRODUTOS_INVALIDOS";
    if ((p.lote ?? "").length > 40 || (p.validade ?? "").length > 20) return "PRODUTOS_INVALIDOS";
  }
  if ((e.retornoMotivo ?? "").length > 200) return "RETORNO_INVALIDO";
  return null;
}

/** Os produtos como o banco recebe: sem campo vazio e com o nome aparado. */
export function produtosParaEnviar(produtos: ProdutoDoRegistro[]): ProdutoDoRegistro[] {
  return produtos
    .map((p) => ({
      nome: p.nome.trim(),
      ...(p.lote?.trim() ? { lote: p.lote.trim() } : {}),
      ...(p.validade?.trim() ? { validade: p.validade.trim() } : {}),
    }))
    .filter((p) => p.nome.length > 0);
}

const recusaSchema = z.object({ ok: z.literal(false), code: z.string() });

const registroSchema = z.object({
  id: z.string(),
  atendimento_id: z.string().nullable(),
  corrige_id: z.string().nullable(),
  motivo_correcao: z.string().nullable(),
  sessao: z.number(),
  feito: z.string().nullable(),
  produtos: z
    .array(
      z.object({ nome: z.string(), lote: z.string().optional(), validade: z.string().optional() }),
    )
    .nullable(),
  area: z.string().nullable(),
  parametros: z.string().nullable(),
  observacao: z.string().nullable(),
  registrado_em: z.string(),
  registrado_por: z.string().nullable(),
});

const retornoSchema = z.object({
  id: z.string(),
  atendimento_id: z.string().nullable(),
  para: z.string(),
  motivo: z.string().nullable(),
  situacao: z.enum(["recommended", "scheduled", "completed", "ignored"]),
});

const lerSchema = z.union([
  recusaSchema,
  z.object({
    ok: z.literal(true),
    registros: z.array(registroSchema),
    tem_mais: z.boolean(),
    proximo: z.string().nullable(),
    retornos: z.array(retornoSchema),
  }),
]);

const gravarSchema = z.union([
  recusaSchema,
  z.object({ ok: z.literal(true), id: z.string(), sessao: z.number() }),
]);

export type RegistroLido = z.infer<typeof registroSchema>;
export type RetornoLido = z.infer<typeof retornoSchema>;

export type RegistrosLidos =
  | { tipo: "recusada"; codigo: string }
  | {
      tipo: "registros";
      registros: RegistroLido[];
      /** Há registros mais antigos que não vieram: peça a próxima página com `proximo`. */
      temMais: boolean;
      proximo: string | null;
      retornos: RetornoLido[];
    };

/** Lê a resposta de `brizu_registro_ler`. Forma inesperada é erro (a tela mostra a falha de leitura). */
export function lerRespostaDosRegistros(bruto: unknown): RegistrosLidos {
  const r = lerSchema.parse(bruto);
  return r.ok
    ? {
        tipo: "registros",
        registros: r.registros,
        temMais: r.tem_mais,
        proximo: r.proximo,
        retornos: r.retornos,
      }
    : { tipo: "recusada", codigo: r.code };
}

export type GravacaoDoRegistro =
  | { ok: true; id: string; sessao: number }
  | { ok: false; codigo: string };

export function lerRespostaDaGravacaoDoRegistro(bruto: unknown): GravacaoDoRegistro {
  const r = gravarSchema.parse(bruto);
  return r.ok ? { ok: true, id: r.id, sessao: r.sessao } : { ok: false, codigo: r.code };
}

/** Registros organizados por atendimento: a versão vigente (a mais nova) primeiro, depois as anteriores. */
export function cadeiaPorAtendimento(registros: RegistroLido[]): Map<string, RegistroLido[]> {
  const porAtendimento = new Map<string, RegistroLido[]>();
  for (const r of registros) {
    if (!r.atendimento_id) continue;
    porAtendimento.set(r.atendimento_id, [...(porAtendimento.get(r.atendimento_id) ?? []), r]);
  }
  return porAtendimento;
}

const TEXTO_DA_RECUSA: Record<string, string> = {
  SEM_SESSAO: "Sua sessão acabou. Entre de novo para ver o registro.",
  NAO_ENCONTRADO: "Não encontramos este atendimento para o seu acesso.",
  SEM_PERMISSAO: "Seu acesso não permite registrar este atendimento.",
  LOJA_SOMENTE_LEITURA:
    "O estabelecimento está em modo leitura: o registro pode ser lido, não alterado.",
  CLIENTE_ARQUIVADO: "Este cliente está arquivado. Reative o cliente para registrar.",
  CURSOR_INVALIDO: "A lista mudou. Atualize a tela e tente de novo.",
  CLIENTE_ANONIMIZADO:
    "Este cliente foi anonimizado a pedido dele. O registro não está mais disponível.",
  ATENDIMENTO_NAO_REGISTRAVEL: "Só dá para registrar um atendimento confirmado ou concluído.",
  ATENDIMENTO_NO_FUTURO: "Este atendimento ainda não aconteceu. Registre depois que ele começar.",
  REGISTRO_DE_OUTRA_PESSOA:
    "Este horário foi marcado para outra pessoa. Ainda não dá para registrar o atendimento dela.",
  REGISTRO_FEITO_INVALIDO: "Diga o que foi feito (de 3 a 500 letras).",
  REGISTRO_INVALIDO: "Algum texto do registro ficou grande demais.",
  PRODUTOS_INVALIDOS: "Confira os produtos: cada um precisa de nome, e há limite de 20 produtos.",
  RETORNO_INVALIDO: "O retorno recomendado precisa ser uma data de hoje até 2 anos à frente.",
  RETORNO_JA_ENVIADO:
    "O convite de retorno deste atendimento já foi ou está sendo enviado. Salve sem a data de retorno.",
  JA_REGISTRADO:
    "Este atendimento já tem registro. Para mudar algo, faça uma correção com o motivo.",
  CORRECAO_INVALIDA: "A correção precisa ser de um registro deste atendimento.",
  CORRECAO_DESATUALIZADA:
    "Este registro já foi corrigido. Atualize a tela e corrija a versão mais nova.",
  MOTIVO_OBRIGATORIO: "Diga o motivo da correção (de 3 a 300 letras).",
  DADOS_INVALIDOS: "Pedido inválido.",
};

export function textoDaRecusaDoRegistro(codigo: string): string {
  return Object.hasOwn(TEXTO_DA_RECUSA, codigo)
    ? TEXTO_DA_RECUSA[codigo]!
    : "Não foi possível concluir agora. Tente de novo.";
}
