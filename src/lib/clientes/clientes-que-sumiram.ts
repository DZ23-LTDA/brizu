import { supabase } from "@/integrations/supabase/client";
import { buildPublicProfileUrl } from "@/lib/infra/public-url";

/**
 * "Clientes que sumiram" (F27-5). A regra (ciclo de volta, quem fica de fora,
 * quem pode ler) mora no banco, em brizu_clientes_que_sumiram; aqui só a
 * leitura por páginas, a mensagem que a equipe envia à mão e o pedido para não
 * ser mais chamado.
 */

export const TAMANHO_DA_PAGINA_DE_SUMIDOS = 30;

export type ClienteQueSumiu = {
  client_id: string;
  nome: string;
  telefone: string;
  visitas: number;
  ultima_visita: string;
  dias_desde_ultima: number;
  dias_desde_primeira: number;
  ciclo_dias: number;
  ciclo_proprio: boolean;
  ultimo_servico: string | null;
  ultimo_profissional: string | null;
  conversa_id: string | null;
  /** número parado: a mensagem sai sem o nome (3279) */
  sem_nome?: boolean;
};

/** Onde a página seguinte começa: a última linha já mostrada. */
export type CursorDeSumidos = { ultima: string; id: string };

type PaginaDeSumidos = { clientes: ClienteQueSumiu[]; proximo: CursorDeSumidos | null };

/** Pede uma linha a mais para saber se há próxima página. */
export async function lerClientesQueSumiram(
  shopId: string,
  cursor: CursorDeSumidos | null,
  cliente: typeof supabase = supabase,
): Promise<PaginaDeSumidos> {
  const { data, error } = await cliente.rpc("brizu_clientes_que_sumiram", {
    _shop_id: shopId,
    ...(cursor ? { _apos_ultima: cursor.ultima, _apos_id: cursor.id } : {}),
    _limite: TAMANHO_DA_PAGINA_DE_SUMIDOS + 1,
  });
  if (error) throw new Error("Não foi possível carregar os clientes que sumiram.");
  const lidos = (data ?? []) as ClienteQueSumiu[];
  const pagina = lidos.slice(0, TAMANHO_DA_PAGINA_DE_SUMIDOS);
  // na falha, todas saem sem o nome: a lista continua, e nenhum nome vai para quem não é
  const semNome = await cliente.rpc("brizu_fichas_sem_nome_na_mensagem", {
    _client_ids: pagina.map((c) => c.client_id),
  });
  const quais = new Set(semNome.error ? pagina.map((c) => c.client_id) : (semNome.data ?? []));
  const clientes = pagina.map((c) => ({ ...c, sem_nome: quais.has(c.client_id) }));
  const ultimo = clientes.at(-1);
  return {
    clientes,
    proximo:
      lidos.length > TAMANHO_DA_PAGINA_DE_SUMIDOS && ultimo
        ? { ultima: ultimo.ultima_visita, id: ultimo.client_id }
        : null,
  };
}

/** A pessoa pediu para não ser mais chamada: sai da lista e das campanhas. */
export async function naoChamarMais(
  shopId: string,
  clientId: string,
  cliente: typeof supabase = supabase,
): Promise<void> {
  const { error } = await cliente.rpc("brizu_nao_chamar_mais", {
    _shop_id: shopId,
    _client_id: clientId,
  });
  if (error) throw new Error("Não foi possível registrar o pedido.");
}

/** "Corte com Mateo", "Corte", "com Mateo" ou nada. */
export function ultimoAtendimento(c: ClienteQueSumiu): string {
  return [c.ultimo_servico, c.ultimo_profissional && `com ${c.ultimo_profissional}`]
    .filter(Boolean)
    .join(" ");
}

/** Por que esta pessoa entrou na lista, com o critério à vista. */
export function criterio(c: ClienteQueSumiu): string {
  if (c.ciclo_proprio) return `Costuma voltar a cada ${c.ciclo_dias} dias.`;
  const historico =
    c.visitas === 1 ? `Primeira visita há ${c.dias_desde_primeira} dias` : `${c.visitas} visitas`;
  return `${historico}: vale o padrão do estabelecimento, de ${c.ciclo_dias} dias.`;
}

export function mensagemDeRetorno(
  c: ClienteQueSumiu,
  loja: { name: string; slug: string },
): string {
  const sair = "Se preferir não receber mais mensagens, responda SAIR que a gente anota.";
  // número parado: nem nome, nem o que se sabe das visitas de quem talvez seja outra pessoa
  if (c.sem_nome) {
    return (
      `Oi! Aqui é da ${loja.name}. Quer marcar um horário? ` +
      `${buildPublicProfileUrl(loja.slug)}\n\n${sair}`
    );
  }
  const primeiroNome = c.nome.trim().split(/\s+/)[0];
  const atendimento = ultimoAtendimento(c);
  const detalhe = atendimento ? ` (${atendimento})` : "";
  return (
    `Oi, ${primeiroNome}! Aqui é a equipe de ${loja.name}. ` +
    `Faz ${c.dias_desde_ultima} dias desde a sua última visita${detalhe}. ` +
    `Quer marcar o próximo horário? ${buildPublicProfileUrl(loja.slug)}\n\n` +
    sair
  );
}
