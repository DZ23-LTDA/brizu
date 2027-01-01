/**
 * Peças do servidor da exclusão de conta, usadas pela própria pessoa
 * (exclusao-de-conta.functions.ts) e pela equipe (platform-exclusoes.functions.ts).
 * Tabela: supabase/migrations/20261124001460_brizu_exclusao_de_conta.sql.
 *
 * Decisão (2026-11-26): pedido PENDENTE não bloqueia a conta no Auth. É um
 * período de carência: a conta segue ativa até a equipe concluir (até 15
 * dias), e a tela diz isso. O bloqueio automático foi retirado porque o Auth
 * não tem escrita condicional — cada versão dele abria uma corrida nova entre
 * o estado do pedido e o ban (ver auditorias do lote). Nenhuma loja nem a LGPD
 * exige bloquear durante o prazo; exigem iniciar a exclusão no app e concluí-la.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

type Erro = { code?: string; message: string } | null;

export type Consulta = {
  insert: (linha: Record<string, unknown>) => Consulta;
  update: (linha: Record<string, unknown>) => Consulta;
  select: (colunas: string) => Consulta;
  eq: (coluna: string, valor: unknown) => Consulta;
  order: (coluna: string, o: { ascending: boolean }) => Consulta;
  limit: (n: number) => Consulta;
  maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: Erro }>;
  then: PromiseLike<{ data: unknown; error: Erro }>["then"];
};

/**
 * Consulta sem os tipos gerados (tabela nova e lista genérica de vínculos).
 * Síncrona de propósito: a consulta é "thenable" — vinda de uma função async,
 * o await a executaria antes dos filtros.
 */
export function tabela(nome: string): Consulta {
  return (supabaseAdmin as unknown as { from: (t: string) => Consulta }).from(nome);
}
export const pedidosDeExclusao = () => tabela("account_deletion_requests");
