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
  /** R61: o primeiro nome de quem vai ser atendido, quando não é o dono da ficha (atendidoNoAviso) */
  atendido?: string | null;
}): string {
  if (entrada.aConferir) {
    return `${saudacao(null)} Um horário ${noLugar(entrada.loja)} foi marcado com este número para ${entrada.quando}. Se não foi você, ou para remarcar ou cancelar, responda esta mensagem.`;
  }
  const deQuem = entrada.atendido ? `O horário de ${entrada.atendido}` : "Seu horário";
  const texto = `${saudacao(entrada.nome)} ${deQuem} ${noLugar(entrada.loja)} está confirmado para ${entrada.quando}. Até lá!`;
  const linhas = [texto];
  if (entrada.linkDoHorario) {
    linhas.push(
      `Ver, remarcar ou cancelar ${entrada.atendido ? `o horário de ${entrada.atendido}` : "seu horário"}: ${entrada.linkDoHorario}`,
    );
  }
  if (entrada.deNovo) linhas.push(entrada.deNovo);
  return linhas.join("\n");
}

export function confirmacaoDeSerie(entrada: {
  nome?: string | null;
  /** R61: primeiro nome de quem será atendido, quando a série é de outra pessoa */
  atendido?: string | null;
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
  const de = entrada.atendido ? ` de ${entrada.atendido}` : "";
  if (entrada.datas.length === 0) {
    const quais = de ? `Os horários${de}` : "Seus horários";
    return `${saudacao(entrada.nome)} ${quais} ${lugar} estão confirmados. Até lá!${linha}`;
  }
  if (entrada.datas.length === 1) {
    const qual = de ? `O horário${de}` : "Seu horário";
    return `${saudacao(entrada.nome)} ${qual} ${lugar} está confirmado para ${entrada.datas[0]}. Até lá!${linha}`;
  }
  const quais = de
    ? `Os ${entrada.datas.length} horários${de}`
    : `Seus ${entrada.datas.length} horários`;
  return `${saudacao(entrada.nome)} ${quais} ${lugar} estão confirmados: ${entrada.datas.join("; ")}. Até lá!${linha}`;
}

export function cancelamentoDeHorario(entrada: {
  nome?: string | null;
  loja?: string | null;
  quando?: string | null;
  /** o valor pago ficou para o estabelecimento devolver; telefone já no formato da tela */
  devolucao?: { telefone: string | null };
  /** false no e-mail, que não chega ao atendimento do estabelecimento */
  aceitaResposta?: boolean;
  /** R61: o primeiro nome de quem ia ser atendido, quando não é o dono da ficha (atendidoNoAviso) */
  atendido?: string | null;
}): string {
  const quando = entrada.quando ? ` para ${entrada.quando}` : "";
  const deQuem = entrada.atendido ? `o agendamento de ${entrada.atendido}` : "seu agendamento";
  const frases = [
    `${saudacao(entrada.nome, ",")} ${deQuem} ${noLugar(entrada.loja)}${quando} foi cancelado.`,
  ];
  if (entrada.devolucao) {
    frases.push("O estabelecimento precisa devolver o valor que você pagou.");
    if (entrada.devolucao.telefone) frases.push(`Fale com ele: ${entrada.devolucao.telefone}.`);
  }
  if (entrada.aceitaResposta !== false)
    frases.push("Para marcar outro horário, responda esta mensagem.");
  return frases.join(" ");
}

const comoResponder = (aceitaResposta: boolean): string =>
  aceitaResposta
    ? "responda esta mensagem ou fale com o estabelecimento"
    : "fale com o estabelecimento";

export function atrasoDoProfissional(entrada: {
  nome?: string | null;
  profissional: string;
  loja?: string | null;
  /** é no dia de hoje, no relógio do estabelecimento */
  hoje: boolean;
  /** horas já escritas, na ordem: a última que o cliente soube e a nova */
  horarios: { de: string; para: string }[];
  /** false no e-mail, que não chega ao atendimento do estabelecimento */
  aceitaResposta: boolean;
}): string {
  const mudancas = entrada.horarios.map((h) => `das ${h.de} para as ${h.para}`).join(" e ");
  const hoje = entrada.hoje ? " de hoje" : "";
  const passou =
    entrada.horarios.length > 1
      ? `Os seus horários${hoje} ${noLugar(entrada.loja)} passaram`
      : `O seu horário${hoje} ${noLugar(entrada.loja)} passou`;
  return `${saudacao(entrada.nome)} ${entrada.profissional} está com um pequeno atraso. ${passou} ${mudancas}. Se não puder, ${comoResponder(entrada.aceitaResposta)}.`;
}

/** A equipe mudou a hora. `de` e `para`: "quinta-feira, 15/01 às 14:00"; sem `de`, não se sabe qual hora o cliente conhece. */
export function horarioMudado(entrada: {
  nome?: string | null;
  loja?: string | null;
  de: string | null;
  para: string;
  profissional: string;
  /** false no e-mail, que não chega ao atendimento do estabelecimento */
  aceitaResposta: boolean;
}): string {
  const nome = entrada.nome?.trim();
  const mudou = entrada.de
    ? `era ${entrada.de}, e agora é ${entrada.para}`
    : `agora é ${entrada.para}`;
  const saida = entrada.aceitaResposta ? "responda esta mensagem" : "fale com o estabelecimento";
  return `${nome ? `Oi, ${nome}!` : "Oi!"} Seu horário ${noLugar(entrada.loja)} mudou: ${mudou}, com ${entrada.profissional}. Se não puder, ${saida}.`;
}

/** Quem não vem: uma mensagem com todos os horários da pessoa. Cada item já vem escrito, com o link quando há o que escolher. */
export function profissionalAusente(entrada: {
  nome?: string | null;
  loja?: string | null;
  ausente: string;
  /** todos os horários são de hoje */
  hoje: boolean;
  itens: string[];
}): string {
  const nome = entrada.nome?.trim();
  const quando = entrada.hoje ? "hoje" : "no horário marcado";
  return `${nome ? `Olá, ${nome}!` : "Olá!"} ${entrada.ausente} não poderá atender ${quando} ${noLugar(entrada.loja)}.\n${entrada.itens.join("\n")}`;
}

/** Vários horários cancelados de uma vez pela equipe (3467): uma mensagem só. */
export function cancelamentoDeVarios(entrada: {
  nome?: string | null;
  loja?: string | null;
  /** `atendido`: como no cancelamento de um só (atendidoNoAviso), para quem marcou para outra pessoa */
  horarios: { quando: string; atendido?: string | null }[];
}): string {
  return `${saudacao(entrada.nome, ",")} estes agendamentos ${noLugar(entrada.loja)} foram cancelados:\n${entrada.horarios
    .map((h) => `• ${h.quando}${h.atendido ? `, de ${h.atendido}` : ""}`)
    .join("\n")}\nPara marcar outro horário, responda esta mensagem.`;
}

export function ofertaDeVaga(entrada: {
  nome?: string | null;
  servico?: string | null;
  quando: string;
  /** onde reservar; sem ele (estabelecimento sem reserva online), a equipe confirma pela resposta */
  link?: string | null;
}): string {
  const servico = entrada.servico ? `para ${entrada.servico} ` : "";
  const como = entrada.link
    ? `Reserve em ${entrada.link} (a vaga é de quem reservar primeiro).`
    : "Se ainda quiser, responda esta mensagem: a vaga é de quem confirmar primeiro com a equipe.";
  return `${saudacao(entrada.nome)} Abriu uma vaga ${servico}em ${entrada.quando}. ${como} Se não der desta vez, você continua na lista de espera. Para sair dela, use “Sair da lista” em Minha conta, na seção “Esperando vaga”, ou responda esta mensagem e a equipe tira o seu nome.`;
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

/** Código que prova o número novo de quem pede para corrigir o telefone sem ter conta. */
export function codigoDoNumeroNovo(codigo: string): string {
  return `Seu código para confirmar o número novo é ${codigo}. Ele vale por 5 minutos. Se não foi você, ignore esta mensagem.`;
}

/** A plataforma corrigiu o que a pessoa pediu, no lugar do estabelecimento. `dados`: "nome e telefone". */
export function correcaoFeita(dados: string, loja: string): string {
  return `Seu pedido foi atendido: o Brizu corrigiu ${dados} no estabelecimento ${loja}.`;
}

/** Ninguém do estabelecimento consegue responder, e o que falta a plataforma não pode tratar. Texto legal aprovado pela
 * dona em 01/01/2027: não mudar sem ela. */
export function correcaoSegueAberta(link: string): string {
  return `Não há ninguém do estabelecimento para responder agora. Seu pedido de correção continua aberto. Se preferir, você pode pedir para apagar seus dados em ${link}: isso não depende do estabelecimento.`;
}

/** Código para pedir a exclusão dos dados sem ter conta: diz para que serve a quem o recebe sem ter pedido. */
export function codigoDeExclusao(codigo: string): string {
  return `Seu código para pedir a exclusão dos seus dados é ${codigo}. Ele vale por 5 minutos. Se não foi você, ignore esta mensagem.`;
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
