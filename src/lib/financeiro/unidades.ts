/**
 * Várias unidades (PLANO-BRIZU 1.231, migração 20261124003750): o banco decide de quais lojas quem
 * pergunta é dona e soma; a tela não recebe nome de cliente, profissional nem serviço.
 */
import { supabase } from "@/integrations/supabase/client";
import type { RelatorioDaLoja } from "@/lib/financeiro/relatorio";

export type NumerosDaUnidade = Pick<RelatorioDaLoja, "atendimentos" | "livro">;

export type Unidade = { id: string; nome: string } & (
  | { erro: true }
  | (NumerosDaUnidade & {
      erro: false;
      vencida: boolean;
      clientes: Pick<RelatorioDaLoja["clientes"], "total" | "novos">;
    })
);

export type ResumoDasUnidades = {
  lojas: Unidade[];
  /** quantas não entraram no total */
  faltaram: number;
  total: NumerosDaUnidade;
};

/** O banco recusa período maior; `de` e `ate` são dias (AAAA-MM-DD), os dois incluídos. */
export const DIAS_NO_MAXIMO = 366;

export async function lerUnidades(de: string, ate: string): Promise<ResumoDasUnidades> {
  const { data, error } = await supabase.rpc("brizu_resumo_das_unidades", { _de: de, _ate: ate });
  if (error) throw error;
  return data as unknown as ResumoDasUnidades;
}
