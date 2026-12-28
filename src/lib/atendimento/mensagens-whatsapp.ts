/**
 * Textos das mensagens de WhatsApp que o Brizu manda ao CLIENTE (confirmação,
 * cancelamento, vaga na lista de espera, aviso de falta, avaliação). Funções
 * puras, para o contrato dos textos (tests/unit/textos-de-whatsapp.test.ts):
 *
 *  - saudação sem lacuna: sem nome sai "Olá!", nunca "Olá !";
 *  - frase inteira, sem sigla nem código técnico solto; a referência do pagamento
 *    (que o cliente pode citar) só entra com o rótulo "Referência do pagamento:";
 *  - todo caminho de resposta diz COMO: "responda esta mensagem" (a mensagem
 *    sai do WhatsApp da própria loja, então a resposta chega a ela);
 *  - dinheiro no formato brasileiro (R$ 50,00), nunca "R$ 50.00";
 *  - sem emoji no lugar de palavra (o leitor de tela lê o nome do desenho no meio
 *    da frase) e sem depender de *negrito* ou outra formatação.
 * O lembrete de 24 h e 2 h tem o seu: src/lib/lembrete-texto.ts.
 */

/** "Olá Maria!" / "Olá!" (com `pontuacao` ",": "Olá Maria," / "Olá,"). */
export function saudacao(nome: string | null | undefined, pontuacao: "!" | "," = "!"): string {
  const limpo = nome?.trim();
  return limpo ? `Olá ${limpo}${pontuacao}` : `Olá${pontuacao}`;
}

/** "em Barbearia do Zé" ou "no estabelecimento": sem artigo antes do nome, que pode ser masculino ou feminino. */
export function noLugar(loja: string | null | undefined): string {
  const nome = loja?.trim();
  return nome ? `em ${nome}` : "no estabelecimento";
}

const doLugar = (loja: string | null | undefined): string => {
  const nome = loja?.trim();
  return nome ? `de ${nome}` : "do estabelecimento";
};

export function confirmacaoDeHorario(entrada: {
  nome?: string | null;
  loja?: string | null;
  quando: string;
  /** linha de "Agendar de novo", quando houver */
  deNovo?: string | null;
  /** link para ver, remarcar ou cancelar sem conta (criarLinkDoHorario), como nos lembretes */
  linkDoHorario?: string | null;
  /** o número é de outra pessoa cadastrada (3411): quem lê pode não ter marcado. Sem nome e sem link */
  aConferir?: boolean;
}): string {
  if (entrada.aConferir) {
    return `${saudacao(null)} Um horário ${noLugar(entrada.loja)} foi marcado com este número para ${entrada.quando}. Se não foi você, ou para remarcar ou cancelar, responda esta mensagem.`;
  }
  const texto = `${saudacao(entrada.nome)} Seu horário ${noLugar(entrada.loja)} está confirmado para ${entrada.quando}. Até lá!`;
  const linhas = [texto];
  if (entrada.linkDoHorario) {
    linhas.push(`Ver, remarcar ou cancelar seu horário: ${entrada.linkDoHorario}`);
  }
  if (entrada.deNovo) linhas.push(entrada.deNovo);
  return linhas.join("\n");
}

export function confirmacaoDeSerie(entrada: {
  nome?: string | null;
  loja?: string | null;
  datas: string[];
  /** link de remarcar ou cancelar do PRIMEIRO horário da série (os demais trazem o seu no lembrete) */
  linkDoPrimeiro?: string | null;
}): string {
  const lugar = noLugar(entrada.loja);
  // uma data só: o link é desse horário; várias: é do primeiro, e cada lembrete traz o seu
  const linha = !entrada.linkDoPrimeiro
    ? ""
    : entrada.datas.length <= 1
      ? `\nPara remarcar ou cancelar este horário: ${entrada.linkDoPrimeiro}.`
      : `\nPara remarcar ou cancelar o primeiro horário: ${entrada.linkDoPrimeiro}. Cada lembrete traz o link do seu horário.`;
  if (entrada.datas.length === 0) {
    return `${saudacao(entrada.nome)} Seus horários ${lugar} estão confirmados. Até lá!${linha}`;
  }
  if (entrada.datas.length === 1) {
    return `${saudacao(entrada.nome)} Seu horário ${lugar} está confirmado para ${entrada.datas[0]}. Até lá!${linha}`;
  }
  return `${saudacao(entrada.nome)} Seus ${entrada.datas.length} horários ${lugar} estão confirmados: ${entrada.datas.join("; ")}. Até lá!${linha}`;
}

export function cancelamentoDeHorario(entrada: {
  nome?: string | null;
  loja?: string | null;
  quando?: string | null;
  /** o valor pago ficou para o estabelecimento devolver; telefone já no formato da tela */
  devolucao?: { telefone: string | null };
  /** false no e-mail, que não chega ao atendimento do estabelecimento */
  aceitaResposta?: boolean;
}): string {
  const quando = entrada.quando ? ` para ${entrada.quando}` : "";
  const frases = [
    `${saudacao(entrada.nome, ",")} seu agendamento ${noLugar(entrada.loja)}${quando} foi cancelado.`,
  ];
  if (entrada.devolucao) {
    frases.push("O estabelecimento precisa devolver o valor que você pagou.");
    if (entrada.devolucao.telefone) frases.push(`Fale com ele: ${entrada.devolucao.telefone}.`);
  }
  if (entrada.aceitaResposta !== false)
    frases.push("Para marcar outro horário, responda esta mensagem.");
  return frases.join(" ");
}

export function ofertaDeVaga(entrada: {
  nome?: string | null;
  servico?: string | null;
  quando: string;
}): string {
  const servico = entrada.servico ? `para ${entrada.servico} ` : "";
  return `${saudacao(entrada.nome)} Abriu uma vaga ${servico}em ${entrada.quando}. Se ainda tiver interesse na vaga, responda a esta mensagem: a equipe do estabelecimento confirma o seu horário.`;
}

export function dinheiroBR(valor: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .format(valor)
    .replace(/\u00a0/g, " ");
}

export function avisoDeFaltaCobrada(entrada: {
  nome?: string | null;
  loja?: string | null;
  valor: number;
  /** referência do pagamento (o recibo que o cliente pode citar), quando houver */
  referencia?: string | null;
}): string {
  const ref = entrada.referencia ? ` Referência do pagamento: ${entrada.referencia}.` : "";
  return `${saudacao(entrada.nome, ",")} registramos sua falta e cobramos ${dinheiroBR(entrada.valor)} no cartão cadastrado, conforme a política de faltas ${doLugar(entrada.loja)}.${ref} Dúvidas? Responda esta mensagem.`;
}

export function pedidoDeAvaliacao(entrada: { nome?: string | null; loja?: string | null }): string {
  const loja = entrada.loja?.trim() || "o nosso estabelecimento";
  return `${saudacao(entrada.nome)} Obrigado por escolher ${loja}. Como foi sua experiência? Responda com uma nota de 1 a 5 (5 é ótimo).`;
}

export function respostaDaAvaliacao(entrada: {
  nome?: string | null;
  loja?: string | null;
  resposta: string;
}): string {
  const loja = entrada.loja?.trim() || "O estabelecimento";
  return `${saudacao(entrada.nome)} ${loja} respondeu sua avaliação:\n\n"${entrada.resposta}"`;
}

/** Código de acesso enviado pelo WhatsApp: o número por extenso, sem símbolo em volta. */
export function codigoDeAcesso(codigo: string): string {
  return `Seu código de acesso do Brizu é ${codigo}. Ele vale por 5 minutos. Não compartilhe com ninguém.`;
}

/** Convite para avaliar, depois do atendimento (mandado pela Sofia). */
export function conviteParaAvaliar(entrada: {
  nome?: string | null;
  loja?: string | null;
  link?: string | null;
}): string {
  const primeiro = entrada.nome?.trim().split(/\s+/)[0];
  const ola = primeiro ? `Oi ${primeiro}!` : "Oi!";
  const texto = `${ola} Aqui é a Sofia, ${doLugar(entrada.loja)}. Como foi seu atendimento? Sua opinião nos ajuda muito.`;
  return entrada.link ? `${texto}\n\nDeixe sua avaliação: ${entrada.link}` : texto;
}

/** Convite de retorno (3484). É divulgação: só com aceite, e nunca diz qual foi o serviço. */
export function conviteDeRetorno(entrada: {
  nome?: string | null;
  loja: string;
  link: string;
}): string {
  const primeiro = entrada.nome?.trim().split(/\s+/)[0];
  const ola = primeiro ? `Oi, ${primeiro}.` : "Oi!";
  return `${ola} Está na hora do seu retorno em ${entrada.loja.trim()}. Escolha o melhor horário: ${entrada.link}\n\nPara não receber mais, responda SAIR.`;
}

/** O estabelecimento bloqueou o número (3436). Não diz que é bloqueio nem o motivo. */
export const NUMERO_BLOQUEADO = "Não foi possível marcar por aqui. Fale com o estabelecimento.";

/** Resposta quando o cliente pede uma pessoa. */
export const CHAMANDO_ATENDENTE = "Claro, já estou chamando alguém aqui para te atender.";

/** Resposta da Sofia quando ela não consegue responder agora. */
export const INSTABILIDADE_DA_SOFIA =
  "Estou com uma instabilidade no sistema. Pode mandar de novo em alguns segundos? Se preferir falar com uma pessoa, responda atendente.";
