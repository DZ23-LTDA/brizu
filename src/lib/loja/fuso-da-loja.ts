import { diaNaLoja, FUSO_PLATAFORMA, horarioNaLoja } from "@/lib/shop-clock";

/**
 * Fuso da loja em palavras de gente: a dona responde "que horas são aí?", nunca escolhe um nome
 * técnico. Os valores guardados são sempre nomes IANA (a lista é a de shops_fuso_escolhido_chk,
 * migração 20261124003260), porque a regra de horário de verão, se voltar, varia por região.
 */
const NOMES: Record<string, string> = {
  "America/Noronha": "horário de Fernando de Noronha",
  "America/Belem": "horário de Brasília",
  "America/Fortaleza": "horário de Brasília",
  "America/Recife": "horário de Brasília",
  "America/Araguaina": "horário de Brasília",
  "America/Maceio": "horário de Brasília",
  "America/Bahia": "horário de Brasília",
  "America/Sao_Paulo": "horário de Brasília",
  "America/Santarem": "horário de Brasília",
  "America/Campo_Grande": "horário de Campo Grande",
  "America/Cuiaba": "horário de Cuiabá",
  "America/Porto_Velho": "horário de Porto Velho",
  "America/Boa_Vista": "horário de Boa Vista",
  "America/Manaus": "horário de Manaus",
  "America/Eirunepe": "horário do Acre",
  "America/Rio_Branco": "horário do Acre",
};

/** "horário de Manaus"; fuso fora da lista aparece com o próprio nome, nunca como Brasília. */
export function nomeDoFuso(fuso: string): string {
  return NOMES[fuso] ?? `horário de ${fuso}`;
}

/** Um fuso para cada relógio do Brasil, do que está mais adiantado para o mais atrasado. */
const UM_POR_RELOGIO = [
  "America/Noronha",
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Rio_Branco",
] as const;

/** Os dois fusos marcam a mesma data e hora neste instante. */
export function mesmoRelogio(a: string, b: string, agora: Date): boolean {
  return (
    diaNaLoja(agora, a) === diaNaLoja(agora, b) &&
    horarioNaLoja(agora, a) === horarioNaLoja(agora, b)
  );
}

/**
 * " (horário de Manaus)" para pôr depois da hora em mensagem ao cliente, que pode estar em outro
 * lugar. Loja no relógio de Brasília não ganha nada: o texto fica como sempre foi.
 */
export function avisoDoFuso(instante: string | Date, fuso: string): string {
  const nome = outroRelogio(instante, fuso);
  return nome ? ` (${nome})` : "";
}

/** "horário de Manaus", ou null quando a loja segue o relógio de Brasília naquele instante. */
export function outroRelogio(instante: string | Date, fuso: string): string | null {
  return mesmoRelogio(fuso, FUSO_PLATAFORMA, new Date(instante)) ? null : nomeDoFuso(fuso);
}

/**
 * As opções de "que horas são aí?": uma por relógio. Onde o fuso sugerido pelo município marca a
 * mesma hora, a opção é ele (Cuiabá, e não Manaus, para uma loja de Mato Grosso).
 */
export function relogiosParaEscolher(sugerido: string, agora: Date): string[] {
  return UM_POR_RELOGIO.map((fuso) => (mesmoRelogio(fuso, sugerido, agora) ? sugerido : fuso));
}
