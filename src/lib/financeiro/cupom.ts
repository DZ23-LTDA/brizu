/**
 * Os dados do cupom da comanda (20261124003609): um só corpo no banco, com a porta da equipe e a do cliente.
 * As duas respostas viram o recibo pelo mesmo caminho.
 */
import { supabase } from "@/integrations/supabase/client";
import {
  comandaDoRecibo,
  linhasDoRecibo,
  type ComandaDoRecibo,
  type FormaPaga,
  type GorjetaPaga,
  type LinhaDoRecibo,
} from "@/lib/financeiro/recibo-da-comanda";
import { itemDoPacote, type SessaoDePacote } from "@/lib/comum/sessao-de-pacote";

export type ReciboLido = {
  estabelecimento: string;
  razaoSocial: string | null;
  cnpj: string | null;
  fuso: string;
  comanda: ComandaDoRecibo;
  linhas: LinhaDoRecibo[];
};

type DadosDoCupom = {
  estabelecimento: string;
  razao_social: string | null;
  cnpj: string | null;
  fuso: string;
  /** primeiro nome; só a porta da equipe manda */
  cliente?: string | null;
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

export function reciboDosDados(dados: unknown, agendamentoId: string | null): ReciboLido {
  const r = dados as DadosDoCupom;
  const comanda = comandaDoRecibo(
    {
      ...r.comanda,
      appointment_id: agendamentoId,
      client: r.cliente ? { name: r.cliente } : null,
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

/** null = esta pessoa não lê o recibo desta comanda. Falha de leitura lança: não é o mesmo que "não pode". */
export async function lerCupomDaComanda(comandaId: string): Promise<ReciboLido | null> {
  const { data, error } = await supabase.rpc("brizu_cupom_da_comanda", { _comanda_id: comandaId });
  if (error) throw error;
  return data === null ? null : reciboDosDados(data, null);
}
