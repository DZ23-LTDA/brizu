/**
 * Comprovante do pagamento do sinal, na conta do cliente (R62, migração 20261124003270).
 *
 * As leituras são funções do banco com posse pela conta (nunca a tabela de pagamentos, que só a
 * dona do estabelecimento lê); o comprovante não traz id do provedor. Aqui ficam os TEXTOS num lugar
 * só: o que depende da decisão da dona está marcado e se troca sem mexer na tela.
 */
import { supabase } from "@/integrations/supabase/client";
import { lerComprovantesDaResposta, type Comprovante } from "@/lib/cliente/comprovante-conteudo";

export * from "@/lib/cliente/comprovante-conteudo";

export type LeituraDoComprovante = { ok: true; comprovantes: Comprovante[] | null } | { ok: false };

/** Os comprovantes de UM agendamento que a conta logada fez (null: não há, ou não foi ela). */
export async function lerComprovante(agendamentoId: string): Promise<LeituraDoComprovante> {
  try {
    const { data, error } = await supabase.rpc("brizu_comprovante_do_sinal", {
      _appointment_id: agendamentoId,
    });
    if (error) return { ok: false };
    if (data === null || data === undefined) return { ok: true, comprovantes: null };
    const comprovantes = lerComprovantesDaResposta(data);
    // forma inesperada: falha de leitura (tentar de novo), nunca "sem comprovante"
    return comprovantes ? { ok: true, comprovantes } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * O comprovante pela equipe do estabelecimento. `null`: esta conta não pode ver; lista vazia: o atendimento
 * não tem pagamento pela internet.
 */
export async function lerComprovantePelaEquipe(
  agendamentoId: string,
): Promise<LeituraDoComprovante> {
  try {
    const { data, error } = await supabase.rpc("brizu_comprovante_pela_equipe", {
      _appointment_id: agendamentoId,
    });
    if (error) return { ok: false };
    if (data === null || data === undefined) return { ok: true, comprovantes: null };
    const lista = (data as Record<string, unknown>).comprovantes;
    if (Array.isArray(lista) && lista.length === 0) return { ok: true, comprovantes: [] };
    const comprovantes = lerComprovantesDaResposta(data);
    return comprovantes ? { ok: true, comprovantes } : { ok: false };
  } catch {
    return { ok: false };
  }
}

const POR_LEITURA = 100; // o banco olha no máximo 100 ids por vez

/**
 * Quais, entre estes agendamentos, têm comprovante. A lista é lida em blocos de 100. Falha de
 * qualquer bloco devolve null (quem chama pode tentar de novo); nunca "nenhum" no lugar de falha.
 */
export async function agendamentosComComprovante(ids: string[]): Promise<Set<string> | null> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const blocos: string[][] = [];
  for (let i = 0; i < unicos.length; i += POR_LEITURA)
    blocos.push(unicos.slice(i, i + POR_LEITURA));
  try {
    const respostas = await Promise.all(
      blocos.map((bloco) => supabase.rpc("brizu_agendamentos_com_comprovante", { _ids: bloco })),
    );
    const com = new Set<string>();
    for (const { data, error } of respostas) {
      if (error || !Array.isArray(data)) return null;
      for (const id of data) if (typeof id === "string") com.add(id);
    }
    return com;
  } catch {
    return null;
  }
}
