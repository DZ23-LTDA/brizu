/** Preço e duração próprios do profissional num serviço, como o formulário os edita. */
import { lerValorDigitado } from "@/lib/agenda/valor-final";
import type { ValorProprio } from "@/lib/agenda/valor-do-servico";

export type ValoresDigitados = { preco: string; duracao: string };

export const SEM_VALOR_PROPRIO: ValoresDigitados = { preco: "", duracao: "" };

/** Os mesmos limites do cadastro de serviços. */
const DURACAO_MINIMA = 5;
const DURACAO_MAXIMA = 480;
/** O banco recusa a partir daqui (professional_services_price_check). */
const PRECO_TETO = 1_000_000;

export function paraDigitar(v: ValorProprio): ValoresDigitados {
  return {
    preco: v.price === null ? "" : v.price.toFixed(2).replace(".", ","),
    duracao: v.duration_minutes === null ? "" : String(v.duration_minutes),
  };
}

/** Em branco = o do serviço (nulo). Texto que não é um valor aceito devolve o que está errado. */
export function lerDigitados(
  v: ValoresDigitados,
): { ok: true; valor: ValorProprio } | { ok: false; erro: string } {
  const preco = v.preco.trim();
  const duracao = v.duracao.trim();
  const price = preco ? lerValorDigitado(preco) : null;
  if (preco && price === null) return { ok: false, erro: "o preço deve ser um valor em reais" };
  if (price !== null && price >= PRECO_TETO) {
    return { ok: false, erro: "o preço deve ser de até R$ 999.999,99" };
  }
  const minutos = duracao ? Number(duracao) : null;
  if (
    minutos !== null &&
    (!Number.isInteger(minutos) || minutos < DURACAO_MINIMA || minutos > DURACAO_MAXIMA)
  ) {
    return {
      ok: false,
      erro: `a duração deve ficar entre ${DURACAO_MINIMA} e ${DURACAO_MAXIMA} minutos`,
    };
  }
  return { ok: true, valor: { price, duration_minutes: minutos } };
}
