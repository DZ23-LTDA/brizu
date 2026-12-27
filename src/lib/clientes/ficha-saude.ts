/**
 * Ficha de saúde do cliente: o que as RPCs `brizu_ficha_*` devolvem, lido com contrato (resposta fora da forma
 * vira erro de leitura, nunca uma tela quebrada nem uma ficha vazia que parece verdadeira), e o texto de cada
 * recusa. Quem vê o quê é decidido no banco; aqui só se interpreta a resposta.
 */
import { z } from "zod";

import {
  ALERTA_IDS,
  type AlertaId,
  type RespostasDaFicha,
  VERSAO_FORMULARIO,
} from "@/lib/loja/ficha-blocos";

const alertaSchema = z.enum(ALERTA_IDS);

const versaoSchema = z.object({
  id: z.string(),
  preenchida_em: z.string(),
  origem: z.enum(["equipe", "cliente"]),
  preenchida_por: z.string().nullable(),
});

const respostasV1Schema = z.object({
  versao_formulario: z.literal(VERSAO_FORMULARIO),
  blocos: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const fichaSchema = z
  .object({
    id: z.string(),
    respostas: z.unknown(),
    alertas: z.array(alertaSchema),
    /** Ficha de antes do formulário por blocos: o conteúdo vem cru e conta como alerta para a recepção. */
    legado: z.boolean(),
    origem: z.enum(["equipe", "cliente"]),
    versao_formulario: z.number(),
    preenchida_em: z.string(),
  })
  .superRefine((f, ctx) => {
    const v1 = f.legado ? null : respostasV1Schema.safeParse(f.respostas);
    if (v1 && (!v1.success || v1.data.versao_formulario !== f.versao_formulario)) {
      ctx.addIssue({
        code: "custom",
        message: "respostas fora do formulário",
        path: ["respostas"],
      });
    }
  });

const recusaSchema = z.object({ ok: z.literal(false), code: z.string() });

const lerSchema = z.union([
  recusaSchema,
  z.object({
    ok: z.literal(true),
    conteudo: z.literal(false),
    pode_gravar: z.literal(false),
    tem_alerta: z.boolean(),
  }),
  z.object({
    ok: z.literal(true),
    conteudo: z.literal(true),
    pode_gravar: z.boolean(),
    ficha: fichaSchema.nullable(),
    versoes: z.array(versaoSchema),
    versoes_tem_mais: z.boolean(),
    versoes_proximo: z.string().nullable(),
  }),
]);

const gravarSchema = z.union([
  recusaSchema,
  z.object({ ok: z.literal(true), id: z.string(), alertas: z.array(alertaSchema) }),
]);

const sinaisSchema = z.union([
  recusaSchema,
  z.object({ ok: z.literal(true), com_alerta: z.array(z.string()) }),
]);

export type FichaLida =
  | { tipo: "recusada"; codigo: string }
  | { tipo: "so_sinal"; temAlerta: boolean }
  | {
      tipo: "conteudo";
      podeGravar: boolean;
      ficha: {
        id: string;
        /** `null` quando a ficha é de antes do formulário por blocos (`legado`): a tela mostra o conteúdo cru. */
        respostas: RespostasDaFicha | null;
        respostasLegadas: unknown;
        legado: boolean;
        alertas: AlertaId[];
        origem: "equipe" | "cliente";
        preenchidaEm: string;
      } | null;
      versoes: {
        id: string;
        preenchidaEm: string;
        origem: "equipe" | "cliente";
        preenchidaPor: string | null;
      }[];
      /** Há versões mais antigas que não vieram: peça a próxima página com `versoesProximo`. */
      versoesTemMais: boolean;
      versoesProximo: string | null;
    };

/** Lê a resposta de `brizu_ficha_ler`. Forma inesperada = erro (a tela mostra a falha de leitura). */
export function lerRespostaDaFicha(bruto: unknown): FichaLida {
  const r = lerSchema.parse(bruto);
  if (!r.ok) return { tipo: "recusada", codigo: r.code };
  if (!r.conteudo) return { tipo: "so_sinal", temAlerta: r.tem_alerta };
  return {
    tipo: "conteudo",
    podeGravar: r.pode_gravar,
    ficha: r.ficha
      ? {
          id: r.ficha.id,
          respostas: r.ficha.legado ? null : (r.ficha.respostas as unknown as RespostasDaFicha),
          respostasLegadas: r.ficha.legado ? r.ficha.respostas : null,
          legado: r.ficha.legado,
          alertas: r.ficha.alertas,
          origem: r.ficha.origem,
          preenchidaEm: r.ficha.preenchida_em,
        }
      : null,
    versoesTemMais: r.versoes_tem_mais,
    versoesProximo: r.versoes_proximo,
    versoes: r.versoes.map((v) => ({
      id: v.id,
      preenchidaEm: v.preenchida_em,
      origem: v.origem,
      preenchidaPor: v.preenchida_por,
    })),
  };
}

export type GravacaoDaFicha =
  | { ok: true; id: string; alertas: AlertaId[] }
  | { ok: false; codigo: string };

export function lerRespostaDaGravacao(bruto: unknown): GravacaoDaFicha {
  const r = gravarSchema.parse(bruto);
  return r.ok ? { ok: true, id: r.id, alertas: r.alertas } : { ok: false, codigo: r.code };
}

/** Ids dos clientes com alerta de saúde (só o sim, nada do conteúdo). */
export function lerRespostaDosSinais(bruto: unknown): Set<string> {
  const r = sinaisSchema.parse(bruto);
  if (!r.ok) throw new Error(`sinais_recusados:${r.code}`);
  return new Set(r.com_alerta);
}

const TEXTO_DA_RECUSA: Record<string, string> = {
  SEM_SESSAO: "Sua sessão acabou. Entre de novo para ver a ficha.",
  NAO_ENCONTRADO: "Não encontramos esta ficha para o seu acesso.",
  SEM_PERMISSAO: "Seu acesso não permite gravar a ficha de saúde.",
  LOJA_SOMENTE_LEITURA:
    "O estabelecimento está em modo leitura: a ficha pode ser lida, não alterada.",
  CLIENTE_ARQUIVADO: "Este cliente está arquivado. Reative o cliente para alterar a ficha.",
  CURSOR_INVALIDO: "A lista mudou. Atualize a tela e tente de novo.",
  CLIENTE_ANONIMIZADO:
    "Este cliente foi anonimizado a pedido dele. A ficha não está mais disponível.",
  FICHA_INVALIDA: "A ficha veio incompleta. Confira os campos e tente de novo.",
  VERSAO_DESCONHECIDA: "O formulário mudou. Atualize a página e preencha de novo.",
  SAUDE_OBRIGATORIA: "Preencha o bloco de saúde e alergias.",
  BLOCO_NAO_EXISTE: "Um bloco da ficha não existe para este estabelecimento. Atualize a página.",
  BLOCO_INVALIDO:
    "Algum campo da ficha está fora do permitido (texto longo demais ou valor inválido).",
  FICHA_GRANDE_DEMAIS: "A ficha ficou grande demais. Reduza os textos.",
  DADOS_INVALIDOS: "Pedido inválido.",
};

/** Texto em português para o código que o banco devolveu; código desconhecido nunca mostra o código cru. */
export function textoDaRecusaDaFicha(codigo: string): string {
  // o banco devolve MAIÚSCULAS; o validador do código, minúsculas e às vezes com ":bloco" no fim
  const base = codigo.split(":")[0]!.toUpperCase();
  return Object.hasOwn(TEXTO_DA_RECUSA, base)
    ? TEXTO_DA_RECUSA[base]!
    : "Não foi possível concluir agora. Tente de novo.";
}
