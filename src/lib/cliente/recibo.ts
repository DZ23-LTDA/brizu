/** O recibo da comanda na conta do cliente (20261124003430): só de quem fez o agendamento com a conta. */
import { supabase } from "@/integrations/supabase/client";
import {
  comandaDoRecibo,
  linhasDoRecibo,
  type ComandaDoRecibo,
  type FormaPaga,
  type GorjetaPaga,
  type LinhaDoRecibo,
} from "@/lib/financeiro/recibo-da-comanda";
import {
  itemDoPacote,
  type ComprovanteDeSessao,
  type SessaoDePacote,
} from "@/lib/comum/sessao-de-pacote";

export type ReciboDoCliente = {
  estabelecimento: string;
  razaoSocial: string | null;
  cnpj: string | null;
  fuso: string;
  comanda: ComandaDoRecibo;
  linhas: LinhaDoRecibo[];
};

type Resposta = {
  estabelecimento: string;
  razao_social: string | null;
  cnpj: string | null;
  fuso: string;
  pacote?: SessaoDePacote | null;
  comanda: Omit<
    Parameters<typeof comandaDoRecibo>[0],
    "appointment_id" | "client" | "professional"
  > & { profissional: string | null };
  itens: Parameters<typeof comandaDoRecibo>[1];
  formas?: FormaPaga[];
  gorjetas?: GorjetaPaga[];
  devolucoes: { centavos: number; forma: string }[];
  estornado_cents: number;
  em_andamento_cents: number;
};

/** null = não há recibo para esta conta. Falha de leitura lança: não é o mesmo que "não há". */
export async function lerMeuRecibo(agendamentoId: string): Promise<ReciboDoCliente | null> {
  const { data, error } = await supabase.rpc("brizu_meu_recibo", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  if (data === null) return null;
  const r = data as unknown as Resposta;
  const comanda = comandaDoRecibo(
    {
      ...r.comanda,
      appointment_id: agendamentoId,
      professional: r.comanda.profissional ? { name: r.comanda.profissional } : null,
    },
    r.itens,
  );
  return {
    estabelecimento: r.estabelecimento,
    razaoSocial: r.razao_social,
    cnpj: r.cnpj,
    fuso: r.fuso,
    comanda: r.pacote ? { ...comanda, itens: [itemDoPacote(r.pacote), ...comanda.itens] } : comanda,
    linhas: linhasDoRecibo(
      { ...comanda, formas: r.formas, gorjetas: r.gorjetas },
      {
        devolucoes: r.devolucoes.map((d) => ({ ...d, desfeitaEm: null })),
        estornado: r.estornado_cents,
        emAndamento: r.em_andamento_cents,
      },
    ),
  };
}

export async function lerMinhaSessao(agendamentoId: string): Promise<ComprovanteDeSessao | null> {
  const { data, error } = await supabase.rpc("brizu_minha_sessao", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  return data as unknown as ComprovanteDeSessao | null;
}

/** Quais destes agendamentos têm recibo. Falha devolve conjunto vazio: o botão é um extra. */
export function agendamentosComRecibo(ids: string[]): Promise<Set<string>> {
  return emBlocos("brizu_meus_recibos", ids);
}

/** Quais destes têm comprovante de sessão de pacote. */
export function agendamentosComSessao(ids: string[]): Promise<Set<string>> {
  return emBlocos("brizu_minhas_sessoes", ids);
}

async function emBlocos(
  funcao: "brizu_meus_recibos" | "brizu_minhas_sessoes",
  ids: string[],
): Promise<Set<string>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const com = new Set<string>();
  for (let i = 0; i < unicos.length; i += 100) {
    const { data, error } = await supabase.rpc(funcao, {
      _ids: unicos.slice(i, i + 100),
    });
    if (error || !Array.isArray(data)) return new Set();
    for (const id of data) com.add(id);
  }
  return com;
}
