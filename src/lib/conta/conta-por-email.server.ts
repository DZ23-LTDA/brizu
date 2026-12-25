/**
 * "Esse e-mail já tem conta?": UMA leitura indexada, nunca a varredura do Auth com listUsers (que lia só
 * a primeira página, 200 a 1.000 contas, e tratava erro de leitura como "não existe").
 *
 * Devolve o id da conta (comum antes de SSO; conta apagada não conta) ou null. Erro de leitura LANÇA:
 * quem chama NÃO pode seguir como se a conta não existisse (convidaria de novo, criaria um dono novo no
 * lugar do que já existe ou criaria uma conta duplicada).
 *
 * Quem chama devolve a diferença "existe / não existe" só a gestão da loja (convite de acesso e do
 * profissional), à plataforma (recuperação do dono) ou ao portador do convite de reivindicação; o teste
 * dos chamadores (tests/unit/conta-por-email-chamadores.test.ts) prova que a autorização vem antes.
 */
import { logger } from "@/lib/infra/logger";

export type LeitorDeContas = {
  rpc: (
    nome: "brizu_conta_por_email",
    args: { _email: string },
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

export async function contaPorEmail(db: LeitorDeContas, email: string): Promise<string | null> {
  const { data, error } = await db.rpc("brizu_conta_por_email", { _email: email });
  if (error) {
    // a mensagem do banco vai para o log (migração não aplicada, permissão); quem chama vê só a frase
    logger.error("[conta-por-email] falha ao conferir a conta", { causa: error.message });
    throw new Error("Não foi possível conferir a conta.");
  }
  return typeof data === "string" && data !== "" ? data : null;
}
