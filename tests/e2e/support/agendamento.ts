/** O que os specs do agendamento público compartilham: a loja da fixture e a data-alvo. */

export const LOJA = process.env.E2E_BOOK_SLUG ?? "ci-semente-loja-a";
export const SERVICO = new RegExp(process.env.E2E_BOOK_SERVICE ?? "Corte da semente", "i");
export const PROFISSIONAL = new RegExp(
  process.env.E2E_BOOK_PROFESSIONAL ?? "CI Semente Barbearia A \\(dona\\)",
  "i",
);

/** Hoje no fuso da loja, "AAAA-MM-DD". */
export function hojeNaLoja(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Data-alvo do executor (E2E_DIA, calculada uma vez); à mão, hoje + 2. */
export function diaAlvo(): string {
  const dia = process.env.E2E_DIA;
  if (dia) return dia;
  const [a, m, d] = hojeNaLoja().split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + 2)).toISOString().slice(0, 10);
}

/** Dias entre hoje (na loja, AGORA) e a data: o índice do botão na lista de datas. */
export function diasAte(dia: string): number {
  return Math.round(
    (Date.parse(`${dia}T00:00:00Z`) - Date.parse(`${hojeNaLoja()}T00:00:00Z`)) / 86_400_000,
  );
}
