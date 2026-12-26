// Prévia "Esperado em caixa" do fechamento (src/routes/_authenticated/admin/caixa.tsx): o
// número vem do servidor (brizu_previa_do_caixa) e envelhece se entrar movimento depois. Quem
// conta o dinheiro precisa ver DE QUANDO é a conta e perceber quando ela mudou.
import { formatMoney } from "@/lib/comum/format";
import { horarioNaLoja } from "@/lib/shop-clock";

/** Por que a prévia não veio: muda o que a tela diz e se vale tentar de novo. */
export type FalhaDaPrevia = "sem_permissao" | "offline" | "falhou";

// só o marcador da própria função: um 42501 sem ele (a sessão que venceu, authentication_required,
// também é 42501) ou "permission denied" solto de um proxy esconderiam o "Tentar de novo" de quem
// pode, sim, tentar de novo
const MARCAS_SEM_PERMISSAO = /cash_session_preview_forbidden/i;
const MARCAS_REDE = /failed to fetch|networkerror|network request failed|load failed|fetch failed/i;

/**
 * Classifica o erro (ou a promessa rejeitada) da leitura da prévia. Navegador offline vem primeiro:
 * sem rede, nenhuma resposta do servidor é de agora.
 */
export function tipoDaFalhaDaPrevia(
  erro: unknown,
  online: boolean = typeof navigator === "undefined" ? true : navigator.onLine,
): FalhaDaPrevia {
  if (!online) return "offline";
  const e = (erro ?? {}) as { message?: unknown };
  const texto =
    typeof erro === "string"
      ? erro
      : typeof e.message === "string"
        ? e.message
        : erro instanceof Error
          ? erro.message
          : "";
  if (MARCAS_SEM_PERMISSAO.test(texto)) return "sem_permissao";
  if (MARCAS_REDE.test(texto)) return "offline";
  return "falhou";
}

/**
 * O valor e a hora da consulta numa frase só, para o leitor de tela ler os dois juntos. A hora é
 * a do PEDIDO (a conta do servidor é feita depois dele, então nunca parece mais nova do que é),
 * mostrada no fuso da loja (shop-clock), não no do navegador. A RPC não devolve a hora do
 * cálculo: por isso "consultado", e não "calculado".
 */
export function rotuloDaPrevia(
  centavos: number,
  consultadoEm: Date,
  fuso: string | undefined,
): string {
  return `Esperado em caixa: ${formatMoney(centavos / 100)}, consultado às ${horarioNaLoja(consultadoEm, fuso)}`;
}

/** Aviso de que a conta mudou desde a anterior (entrou ou saiu movimento no caixa). */
export function avisoDeMudancaDaPrevia(
  antes: number,
  antesEm: Date,
  fuso: string | undefined,
): string {
  return `O esperado mudou: era ${formatMoney(antes / 100)} às ${horarioNaLoja(antesEm, fuso)}. Confira a diferença de novo.`;
}
