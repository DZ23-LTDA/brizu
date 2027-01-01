/**
 * Preço de cada modelo de IA e o dólar da conta: o ÚNICO lugar com esses números. Só entra preço de página oficial, com o
 * endereço e o dia da consulta. Modelo fora da lista aparece na tela como "sem preço", nunca como zero.
 *
 * Preço que muda com data marcada ganha outra linha, com o dia em que passa a valer: a conta de um mês usa o preço que
 * valia no primeiro dia dele.
 */
export type PrecoDeIa = {
  /** AAAA-MM-DD em que passou a valer; sem ele, vale desde sempre. */
  desde?: string;
  /** dólares por milhão de tokens */
  entrada: number;
  cache: number;
  saida: number;
};

const OPENAI = "https://developers.openai.com/api/docs/pricing";
const GOOGLE = "https://aistudio.google.com/docs/pricing";
const DEEPSEEK = "https://api-docs.deepseek.com/quick_start/pricing";

/** Os dois Flash principais do Gemini dobram de preço na virada do ano. */
const GEMINI_FLASH: PrecoDeIa[] = [
  { entrada: 0.75, cache: 0.075, saida: 3.75 },
  { desde: "2027-01-01", entrada: 1.5, cache: 0.15, saida: 7.5 },
];

/** provedor:modelo, como fica gravado em ai_usage_logs. */
export const PRECOS_DE_IA: Record<
  string,
  { fonte: string; consultadoEm: string; precos: PrecoDeIa[] }
> = {
  "openai:gpt-6-luna": {
    fonte: OPENAI,
    consultadoEm: "2026-12-27",
    precos: [{ entrada: 0.1, cache: 0.01, saida: 0.5 }],
  },
  "gemini:gemini-3.5-flash-lite": {
    fonte: GOOGLE,
    consultadoEm: "2026-12-27",
    precos: [{ entrada: 0.3, cache: 0.03, saida: 2.5 }],
  },
  "gemini:gemini-3.6-flash": { fonte: GOOGLE, consultadoEm: "2026-12-27", precos: GEMINI_FLASH },
  "gemini:gemini-3.8-flash": { fonte: GOOGLE, consultadoEm: "2026-12-27", precos: GEMINI_FLASH },
  // o preço da DeepSeek dobra em horário de pico: vale o de pico, para a estimativa não sair menor que a conta
  "deepseek:deepseek-flash": {
    fonte: DEEPSEEK,
    consultadoEm: "2026-12-27",
    precos: [{ entrada: 0.3, cache: 0.006, saida: 1.2 }],
  },
  "deepseek:deepseek-v4-pro": {
    fonte: DEEPSEEK,
    consultadoEm: "2026-12-27",
    precos: [{ entrada: 1.32, cache: 0.044, saida: 3.96 }],
  },
};

/** Dólar de venda (PTAX) do Banco Central. Fixo de propósito: a conta de um mês não muda a cada vez que a tela abre. */
export const DOLAR_DA_CONTA = {
  reais: 5.6779,
  cotadoEm: "2026-12-24",
  fonte: "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/aplicacao",
} as const;
