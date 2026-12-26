import { diaNaLoja, horarioNaLoja, instanteNaLoja } from "@/lib/shop-clock";

/** Do banco para o campo `datetime-local`: "2026-12-24T23:30" no relógio da loja (`fuso`). */
export function instanteParaCampo(iso: string, fuso: string | undefined): string {
  return Number.isNaN(Date.parse(iso)) ? "" : `${diaNaLoja(iso, fuso)}T${horarioNaLoja(iso, fuso)}`;
}

/** Do campo `datetime-local` para o banco: o que a pessoa digitou é a hora da loja (`fuso`). */
export function campoParaInstante(campo: string, fuso: string | undefined): string {
  return instanteNaLoja(campo.slice(0, 10), campo.slice(11, 16), fuso).toISOString();
}
