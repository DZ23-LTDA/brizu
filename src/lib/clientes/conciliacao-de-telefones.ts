import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { erroDeImpasse } from "@/lib/agenda-acoes";
import { telefoneNacional } from "@/lib/comum/phone";

/**
 * "Possíveis duplicadas" e "Telefone inválido" (R40): as fichas que a forma
 * canônica do telefone separou. A equipe da loja (gestão e recepção, R032) lê;
 * só a gestão corrige (as funções do banco conferem). O grupo sai da lista sozinho quando cada ficha tem o próprio
 * número; nada aqui junta fichas.
 */

const MOTIVOS = ["duplicada", "troca_conflito", "invalido"] as const;
type MotivoDoGrupo = (typeof MOTIVOS)[number];

type FichaDoGrupo = {
  id: string;
  nome: string;
  telefone: string;
  /** Ficha deixada de fora do único por dividir o número com outra. */
  marcada: boolean;
  titular: boolean;
  arquivada: boolean;
  atendimentos: number;
  ultimaVisita: string | null;
};

export type GrupoAberto = {
  id: string;
  motivo: MotivoDoGrupo;
  fichas: FichaDoGrupo[];
};

/** Ficha com telefone que o banco não aceitaria hoje (mesma regra do gatilho). */
export const telefoneInvalido = (telefone: string | null | undefined) =>
  telefoneNacional(telefone) === null;

const texto = (v: unknown) => (typeof v === "string" ? v : "");

function lerFicha(bruta: unknown): FichaDoGrupo | null {
  if (!bruta || typeof bruta !== "object") return null;
  const f = bruta as Record<string, unknown>;
  if (typeof f.id !== "string") return null;
  return {
    id: f.id,
    nome: texto(f.nome) || "Cliente",
    telefone: texto(f.telefone),
    marcada: f.marcada === true,
    titular: f.titular === true,
    arquivada: f.arquivada === true,
    atendimentos: typeof f.atendimentos === "number" ? f.atendimentos : 0,
    ultimaVisita: typeof f.ultima_visita === "string" ? f.ultima_visita : null,
  };
}

/**
 * Os grupos abertos da loja, com as fichas vivas (o banco já ignora id órfão,
 * ficha de outra loja e ficha anonimizada). Grupo "duplicada" que ficou com uma
 * ficha só não aparece: o banco o fecha na próxima revisão.
 */
export async function lerGruposAbertos(shopId: string): Promise<GrupoAberto[]> {
  const { data, error } = await supabase.rpc("brizu_conciliacao_da_loja", { _loja: shopId });
  if (error) throw error;
  return (
    (data ?? [])
      // motivo que este app não conhece (migração mais nova) ou linha vazia: ignora
      .filter((g) => g && (MOTIVOS as readonly string[]).includes(g.motivo))
      .map(
        (g): GrupoAberto => ({
          id: g.grupo,
          motivo: g.motivo as MotivoDoGrupo,
          fichas: (Array.isArray(g.fichas) ? g.fichas : [])
            .map(lerFicha)
            .filter((f): f is FichaDoGrupo => f !== null),
        }),
      )
      .filter((g) => (g.motivo === "invalido" ? g.fichas.length >= 1 : g.fichas.length >= 2))
  );
}

export async function corrigirTelefoneDaFicha(fichaId: string, telefone: string): Promise<void> {
  const { error } = await supabase.rpc("brizu_ficha_corrigir_telefone", {
    _ficha: fichaId,
    _telefone: telefone,
  });
  if (error) throw error;
}

const MENSAGENS: [RegExp, string][] = [
  [/telefone_ja_cadastrado/, "Esse número já é de outra ficha deste estabelecimento."],
  [/telefone_invalido/, "Use um telefone do Brasil com DDD."],
  [
    /telefone_de_ficha_com_conta_exige_codigo/,
    "Este cliente tem conta no app: ele mesmo troca o telefone, no perfil, com um código.",
  ],
  [
    /loja_somente_leitura/,
    "Este estabelecimento está em modo leitura: o plano precisa estar em dia para alterar fichas.",
  ],
  [/sem_permissao/, "Só quem gerencia o estabelecimento pode corrigir o telefone de uma ficha."],
];

/** Impasse detectado pelo Postgres (40P01): duas gestoras no mesmo grupo; ele aborta uma. */
const MENSAGEM_DE_OUTRA_PESSOA = "Outra pessoa mexeu nesse grupo agora. Tente de novo.";

function codigoETexto(erro: unknown): { codigo: string; texto: string } {
  const e = (erro ?? {}) as { code?: unknown; message?: unknown };
  return {
    codigo: typeof e.code === "string" ? e.code : "",
    texto: erro instanceof Error ? erro.message : String(e.message ?? ""),
  };
}

/**
 * O erro é o impasse (40P01, o mesmo detector da agenda) ou a falha de serialização
 * (40001) de duas gravações juntas; sem código, vale o texto do Postgres.
 */
export function ehConflitoDeGravacao(erro: unknown): boolean {
  const { codigo, texto } = codigoETexto(erro);
  return (
    erroDeImpasse(erro) ||
    codigo === "40001" ||
    // o texto só vale sem código: um erro com outro código não vira "outra pessoa mexeu"
    (codigo === "" && /deadlock detected|could not serialize access/i.test(texto))
  );
}

/** A mensagem para a tela, a partir do erro do banco; `null` = usar a genérica. */
export function mensagemDaConciliacao(erro: unknown): string | null {
  if (ehConflitoDeGravacao(erro)) return MENSAGEM_DE_OUTRA_PESSOA;
  const { texto } = codigoETexto(erro);
  return MENSAGENS.find(([marca]) => marca.test(texto))?.[1] ?? null;
}

export const chaveDosGrupos = (shopId: string) => ["conciliacao-de-telefones", shopId] as const;

/** Contagem para o rótulo da aba e o aviso da lista. Só ligar para a equipe da loja. */
export function useQuantasDuplicadas(shopId: string | null) {
  return useQuery({
    queryKey: chaveDosGrupos(shopId ?? ""),
    enabled: !!shopId,
    queryFn: () => lerGruposAbertos(shopId!),
    select: (grupos) => grupos.length,
  });
}
