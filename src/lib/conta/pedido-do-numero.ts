/** O que a pessoa lê quando a conta só de WhatsApp espera para pôr e-mail ou ser excluída (20261124003447). */
import { formatQuando } from "@/lib/comum/datetime";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

export const SEM_APARELHO =
  "Este navegador não guarda os dados do Brizu. Saia da aba anônima, ou use outro navegador, e entre de novo.";

export const quandoLibera = (iso: string) =>
  `${formatQuando(iso, FUSO_PLATAFORMA)} (horário de Brasília)`;

export const explicarEspera = (iso: string) =>
  `Como a conta só tem o número, conferimos se ele não mudou de dono. Volte por este mesmo aparelho a partir de ${quandoLibera(iso)}. Se você ainda usa um aparelho mais antigo nesta conta, abra o Brizu nele e toque em “Fui eu”: libera na hora.`;
