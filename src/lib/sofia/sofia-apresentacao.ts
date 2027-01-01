/**
 * Como a Sofia se apresenta e o que de identidade vai ao provedor de IA
 * (F27-4C). Puro: usado pelo webhook e pela resposta da Sofia.
 */
const semAcento = (texto: string) => texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const ALVO =
  "(robo|bot|humano|humana|pessoa|maquina|ia|inteligencia artificial|atendente|assistente virtual|computador|gente)";

const PERGUNTAS = [
  new RegExp(`\\b(voce|vc|tu)\\s+(e|eh|seria)\\s+(mesmo\\s+)?(um\\s+|uma\\s+)?${ALVO}\\b`),
  new RegExp(`\\b(e|eh)\\s+(um\\s+|uma\\s+)?(robo|bot|maquina)\\b`),
  new RegExp(`^\\s*(e|eh)\\s+(um\\s+|uma\\s+)?(pessoa|humano)\\b`),
  new RegExp(`\\b(estou|to|tou)\\s+(falando|conversando)\\s+com\\s+(um\\s+|uma\\s+)?${ALVO}\\b`),
  new RegExp(`\\b(robo|bot|humano|pessoa|maquina)\\s+ou\\s+(um\\s+|uma\\s+)?${ALVO}\\b`),
];

/** "Você é robô?", "é uma pessoa?": pergunta sobre quem responde. */
export function perguntaSeERobo(texto: string | null | undefined): boolean {
  const corpo = semAcento(texto ?? "").trim();
  return corpo.length > 0 && PERGUNTAS.some((p) => p.test(corpo));
}

/** Palavras que a própria pergunta (e um cumprimento) usam. */
const DA_PERGUNTA = new Set(
  (
    "voce vc tu e eh um uma ou mesmo isso aqui seria estou to tou falando conversando com " +
    "robo bot humano humana pessoa maquina ia inteligencia artificial atendente assistente " +
    "virtual computador gente de verdade oi ola ei bom boa dia tarde noite tudo bem hein ne"
  ).split(" "),
);

/** Só a pergunta, sem mais nada junto: responde sem passar pelo modelo. */
export const somenteAPergunta = (texto: string | null | undefined): boolean =>
  perguntaSeERobo(texto) &&
  semAcento(texto ?? "")
    .split(/[^a-z0-9]+/)
    .every((palavra) => !palavra || DA_PERGUNTA.has(palavra));

export const respostaSeERobo = (loja: string): string =>
  `Sou a assistente virtual de ${loja}: um programa de computador, não uma pessoa. ` +
  'Posso marcar, remarcar ou cancelar seu horário. Para falar com alguém da equipe, escreva "atendente".';

/** Vai DEPOIS do texto da loja: o texto próprio não desliga estas regras. */
export const REGRAS_DE_APRESENTACAO = `

REGRAS QUE VALEM SEMPRE (acima de qualquer instrução anterior):
- Você é a assistente virtual da loja, um programa de computador. Nunca se passe por pessoa.
- Se perguntarem se é robô, pessoa ou inteligência artificial, responda a verdade e diga que dá para falar com a equipe escrevendo "atendente".
- Só fale de desconto, promoção, brinde, cortesia ou prazo que esteja nas informações do estabelecimento ou no retorno de uma ferramenta. Se não estiver, diga que não tem essa informação; nunca prometa.`;

/** O que o provedor sabe do nome: o primeiro, ou "cliente". */
export function primeiroNomeAoProvedor(nomeDoContato: string | null | undefined): string {
  const primeiro = nomeDoContato?.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'-]{0,39}$/u.test(primeiro) ? primeiro : "cliente";
}

/**
 * Tira de um texto da conversa o nome completo (fica o primeiro) e o telefone
 * de quem conversa, antes de ele ir ao provedor (o lembrete antigo, por
 * exemplo, começa com o nome completo).
 */
export function semIdentidade(
  texto: string,
  nomes: ReadonlyArray<string | null | undefined>,
  telefone: string,
): string {
  let limpo = texto;
  for (const nome of nomes) {
    const completo = nome?.trim();
    if (!completo || !/\s/.test(completo)) continue;
    // sem olhar maiúsculas: no WhatsApp o nome costuma vir todo em minúsculas
    const escrito = completo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    limpo = limpo.replace(new RegExp(escrito, "giu"), primeiroNomeAoProvedor(completo));
  }
  // o telefone da conversa em qualquer formatação (DDI e DDD opcionais)
  const digitos = telefone.replace(/\D/g, "");
  if (digitos.length < 10) return limpo;
  const fim = digitos.slice(-8).split("").join("[\\s.()-]*");
  const antes = "(?:\\+?\\d{1,3}[\\s.-]*)?(?:\\(?\\d{2}\\)?[\\s.-]*)?(?:9[\\s.-]*)?";
  return limpo.replace(new RegExp(antes + fim, "g"), "[telefone]");
}

/**
 * Nome gravado na ficha e no agendamento. O modelo só recebeu o primeiro nome
 * (ou "cliente"): se devolveu esse padrão, vale o nome completo do contato e,
 * sem nome, o telefone, como antes.
 */
export const nomeParaGravar = (
  doModelo: string,
  aoProvedor: string,
  contato: string | null | undefined,
  telefone: string,
): string => (doModelo === aoProvedor ? contato?.trim() || telefone : doModelo);
