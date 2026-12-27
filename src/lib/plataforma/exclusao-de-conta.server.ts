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
import { recebeEmail } from "@/lib/conta/email-verdadeiro";
import { layoutDoEmail } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";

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

const AVISOS = {
  recebido: {
    assunto: "Recebemos seu pedido de exclusão da conta",
    texto:
      "Recebemos o pedido para excluir sua conta do Brizu. A nossa equipe conclui em até 15 dias; até lá a conta segue ativa. Para desistir, entre na conta, abra Excluir minha conta e toque em Desistir da exclusão. Horários já marcados não são cancelados pelo pedido.",
  },
  concluida: {
    assunto: "Sua conta foi excluída",
    texto:
      "Sua conta do Brizu foi excluída. Horários que você não cancelou continuam marcados no estabelecimento.",
  },
} as const;

/**
 * Confirmação curta do pedido e da conclusão. Falha de envio só fica no
 * registro (sem o endereço): o pedido e a exclusão já aconteceram.
 */
export async function avisarSobreExclusao(email: string | null, aviso: keyof typeof AVISOS) {
  if (!recebeEmail(email)) return;
  const { assunto, texto } = AVISOS[aviso];
  try {
    const envio = await sendEmail({
      to: email,
      subject: assunto,
      text: texto,
      html: layoutDoEmail({ titulo: assunto, corpo: `<p class="texto">${texto}</p>` }),
    });
    if (!envio.ok) logger.warn("[exclusao-de-conta] aviso não enviado", { aviso });
  } catch {
    logger.warn("[exclusao-de-conta] aviso não enviado", { aviso });
  }
}
