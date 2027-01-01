/**
 * R61 (20261124003165): a Sofia não marca para outra pessoa nem anota o nome
 * dela. O horário de outra pessoa é marcado pela página da loja, onde quem
 * agenda informa o nome e confirma que pode.
 */
import { oQueConfirma } from "./sofia-confirmacao";

/** Quantas mensagens recentes de quem escreve a trava lê. */
export const MENSAGENS_DO_PEDIDO = 5;

/**
 * Por que a Sofia mandou para a página: o modelo disse que era para outra pessoa
 * (outra_pessoa), ou a leitura das mensagens achou o pedido (pode ser falso positivo,
 * então a frase não afirma que é para outra pessoa).
 */
export type MotivoDaPagina = "modelo" | "texto" | "resposta";

const PAGINA_AFIRMATIVA =
  "Para marcar para outra pessoa, use a nossa página: lá você informa o nome dela.";
const PAGINA_NEUTRA =
  "Para eu não marcar no nome errado, escolha o horário pela nossa página. Lá você diz se é para você ou para outra pessoa.";

export function textoDaPagina(link: string, motivo: MotivoDaPagina = "modelo"): string {
  return `${motivo !== "texto" ? PAGINA_AFIRMATIVA : PAGINA_NEUTRA} ${link}`;
}

/**
 * Só a contagem de cada motivo, para medir o falso positivo: nenhum texto da conversa,
 * nenhum nome, nenhum id. Uma linha por desvio, com o evento fixo para somar nos logs.
 */
export function contarDesvioParaPagina(
  motivo: MotivoDaPagina | "pergunta" | "misto",
  comPagina: boolean,
): void {
  console.info(
    JSON.stringify(
      comPagina
        ? { evento: "sofia_r61_outra_pessoa", motivo }
        : { evento: "sofia_r61_outra_pessoa", motivo: "sem_pagina", origem: motivo },
    ),
  );
}

function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

const PARENTE =
  "(?:filh[oa]|mae|pai|esposa|esposo|marido|parceir[oa]|irma|irmao|avo|vovo|neto|neta|sobrinh[oa]|ti[oa]|namorad[oa]|noiv[oa]|companheir[oa]|amig[oa]|vizinh[oa]|colega|sogr[oa]|cunhad[oa]|genro|nora|prim[oa]|madrinha|padrinho|afilhad[oa]|entead[oa]|crianca|bebe|menin[oa])s?";

/** "meus dois filhos", "as três crianças": o número entre o possessivo e o parente. */
const QUANTOS = "(?: (?:dois|duas|tres|quatro|cinco|seis|[2-6]))?";

/**
 * Pede para outra pessoa: um parente ou conhecido com possessivo ou "para o/a"
 * ("minha sogra", "pro meu amigo", "no nome do meu cunhado", "meus dois filhos"),
 * as crianças ou os filhos com artigo ("as crianças", "os dois filhos") ou "outra
 * pessoa". Parente solto ("e aí, amigo") e ela/ele (que costuma ser o profissional)
 * não contam.
 */
const TERCEIRO = new RegExp(
  `\\b(meu|minha|meus|minhas|(pra|para|pro|pros|pras)( (o|a|os|as))?|no nome d[eoa]s?)${QUANTOS} ${PARENTE}\\b|\\b(as|os|das|dos|nas|nos)${QUANTOS} (criancas|bebes)\\b|\\b(a|da|na) crianca\\b|\\b(o|do|no) bebe\\b|\\boutra pessoa\\b`,
);

/** Quem escreve também quer horário ("eu e meu filho", "eu com a minha mãe", "pra mim e pra ela"). */
const PROPRIO =
  /\b(pra|para|pro) (mim|nos)\b|\beu (e|com|mais)\b|\b(e|com) eu\b|\bmim e\b|\bnos (dois|duas)\b|\bmeu (horario|corte)\b/;

/**
 * As mensagens recentes pedem o horário só para outra pessoa, sem incluir quem
 * escreve ("para minha mãe", e não "eu e meu filho")? Vale para o caso de o
 * modelo preparar o horário sem outra_pessoa. Um "eu" solto não conta como
 * incluir o próprio ("eu queria marcar para minha mãe"). O falso positivo manda
 * o link, nunca marca na ficha errada.
 */
export function pedidoSoParaOutraPessoa(mensagens: readonly string[]): boolean {
  const t = normalizar(mensagens.slice(-MENSAGENS_DO_PEDIDO).join(" "));
  return TERCEIRO.test(t) && !PROPRIO.test(t);
}

/**
 * O pedido é de quem escreve E de outra pessoa ("eu e minha filha", "pra mim e pros
 * meus dois filhos"). O horário de quem escreve pode seguir pela Sofia; o da outra
 * pessoa vai pela página, mesmo que o modelo esqueça de dizer.
 */
export function pedidoMisto(mensagens: readonly string[]): boolean {
  const t = normalizar(mensagens.slice(-MENSAGENS_DO_PEDIDO).join(" "));
  return TERCEIRO.test(t) && PROPRIO.test(t);
}

/** Nota no resumo do pedido misto: o horário da outra pessoa é pela página. */
export function notaDaPaginaNoPedidoMisto(link: string): string {
  return `Para quem não é você, o horário é pela nossa página, um por pessoa: lá você informa o nome. ${link}`;
}

/** Um horário em aberto da ficha, como a Sofia lista e o cliente escolhe. */
export type HorarioParaEscolher = {
  id: string;
  /** dia e hora por extenso, no fuso da loja */
  quando: string;
  /** "HH:MM" no fuso da loja */
  hora: string;
  servico: string | null;
  /** "para você", "para Pedro" */
  para: string;
  /** o primeiro nome de quem vai ser atendido; null no horário do próprio */
  atendido: string | null;
  /** o horário é de quem conversa (sem atendido) */
  doProprio: boolean;
};

/**
 * Mais de um horário em aberto e o cliente ainda não apontou qual: a Sofia lista e
 * pergunta, nunca escolhe sozinha. Cada linha traz dia, hora, serviço e para quem.
 */
const INICIO_DA_PERGUNTA = "Você tem mais de um horário marcado. Qual deles?";
const INICIO_DA_PERGUNTA_PELO_NUMERO = "Ainda não sei qual horário.";
/** Começo da mensagem com que a Sofia passa para a equipe depois de duas perguntas. */
export const PASSOU_PARA_A_EQUIPE_SEM_HORARIO =
  "Para não mexer no horário errado, vou chamar alguém da equipe.";

/**
 * A pergunta "qual deles?". Na primeira vez, a lista; na segunda (a resposta anterior não
 * apontou nenhum), a mesma lista pedindo o número, para a pergunta não se repetir igual.
 */
export function perguntaQualHorario(
  horarios: readonly HorarioParaEscolher[],
  vez: 1 | 2 = 1,
): string {
  const linhas = horarios.map(
    (h, i) => `${i + 1}. ${h.quando}: ${h.servico ?? "Atendimento"}, ${h.para}`,
  );
  if (vez === 1) return `${INICIO_DA_PERGUNTA}\n${linhas.join("\n")}`;
  const numeros = horarios.map((_, i) => String(i + 1));
  const opcoes = `${numeros.slice(0, -1).join(", ")} ou ${numeros.at(-1)}`;
  return `${INICIO_DA_PERGUNTA_PELO_NUMERO} Responda com o número: ${opcoes}.\n${linhas.join("\n")}`;
}

/**
 * Quantas vezes a Sofia já fez a pergunta "qual deles?" no pedido em curso. Conta também a
 * pergunta que foi junto num resumo de proposta, para a contagem não voltar a zero.
 */
export function perguntasQualHorarioFeitas(enviadasNoPedido: readonly string[]): number {
  // depois de passar para a equipe, a contagem recomeça: o pedido seguinte tem as duas chances
  let inicio = 0;
  enviadasNoPedido.forEach((t, i) => {
    if (t.includes(PASSOU_PARA_A_EQUIPE_SEM_HORARIO)) inicio = i + 1;
  });
  return enviadasNoPedido
    .slice(inicio)
    .filter((t) => t.includes(INICIO_DA_PERGUNTA) || t.includes(INICIO_DA_PERGUNTA_PELO_NUMERO))
    .length;
}

const ORDINAIS = [
  "primeiro",
  "segundo",
  "terceiro",
  "quarto",
  "quinto",
  "sexto",
  "setimo",
  "oitavo",
  "nono",
  "decimo",
];
const DIAS_DA_SEMANA = ["segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo"];
/** "o meu", "pra mim": o horário de quem escreve (e não "o meu filho") */
const DO_PROPRIO = new RegExp(
  `\\b(meu|minha|pra mim|para mim|o seu|a sua)\\b(?!${QUANTOS} ${PARENTE}\\b)`,
);
/** "o do meu filho", "o das crianças": os horários de quem não é quem escreve. */
const DE_PARENTE = new RegExp(`\\b(?:meu|minha|meus|minhas)${QUANTOS} ${PARENTE}\\b`);
/**
 * A hora do horário ATUAL: "o das 16h", "a de 10:30" (e não "para as 16h" nem "um horário
 * de 16h", a hora nova).
 */
const HORA_ATUAL =
  /\b(?:o|a)\s+(?:das|da|de|do)\s+(\d{1,2})(?::(\d{2})|h(\d{2})?| ?horas?)(?![\w:])/g;
/** O dia do horário ATUAL: "o de sábado", "o da sexta" (e não "para sábado"). */
const DIA_ATUAL = new RegExp(`\\b(?:o|a)\\s+(?:de|do|da)\\s+(${DIAS_DA_SEMANA.join("|")})\\b`, "g");

/**
 * A posição na lista dita de forma explícita: o trecho é só o número ("2"), ou ele vem
 * depois de "o", "a", "opção", "número" e fecha o trecho ("o 2", "a opção 2", "o 2 por
 * favor"). Número solto no meio da frase ("dia 2", "2 pessoas", "o 2 de janeiro", "o 2
 * horários") não é posição.
 */
function posicaoExplicita(t: string, posicao: number): boolean {
  const n = String(posicao);
  return (
    new RegExp(`^\\s*${n}\\s*[o\u00ba]?\\s*$`).test(t) ||
    new RegExp(
      `\\b(?:o|a|opcao|numero)\\s+${n}[o\u00ba]?(?=\\s*$|\\s+(?:por favor|mesmo|esse|essa|ai|ok)\\b)`,
    ).test(t)
  );
}

/**
 * Quais dos horários listados um trecho aponta. Vale primeiro o que identifica: a posição
 * dita de forma explícita ("o 2", "o segundo", "o último"), o nome de quem vai ser
 * atendido ("o do Pedro"), o próprio ("o meu") e o parente ("o do meu filho", que aponta
 * os horários de terceiros; com o nome colado, "minha filha Lia", só aquele). A hora ou o
 * dia do horário atual ("o das 16h", "o de sábado") só estreitam quando uma espécie de
 * referência identificou: com duas ("o do meu filho o meu é o das 10h") ou com a hora
 * apontando outro ("o meu e o das 16h"), valem todos e a Sofia pergunta de novo. A hora ou
 * o dia novos ("para as 16h", "para sábado") não apontam nada.
 */
function apontadosNoTrecho(t: string, horarios: readonly HorarioParaEscolher[]): Set<string> {
  const palavras = t.split(/[^a-z0-9]+/);
  const horas = [...t.matchAll(HORA_ATUAL)].map(
    (m) => `${m[1].padStart(2, "0")}:${m[2] ?? m[3] ?? "00"}`,
  );
  const dias = [...t.matchAll(DIA_ATUAL)].map((m) => m[1]);
  const nome = (h: HorarioParaEscolher) => (h.atendido ? normalizar(h.atendido) : "");
  const peloNome = horarios.filter((h) => h.atendido && palavras.includes(nome(h)));
  const nomeColado = peloNome.some((h) => new RegExp(`${PARENTE} ${nome(h)}\\b`).test(t));
  const doParente = !nomeColado && DE_PARENTE.test(t);
  const especies = [
    horarios.filter(
      (h, i) =>
        posicaoExplicita(t, i + 1) ||
        palavras.includes(ORDINAIS[i] ?? "") ||
        (i === horarios.length - 1 && palavras.includes("ultimo")),
    ),
    peloNome,
    DO_PROPRIO.test(t) ? horarios.filter((h) => h.doProprio) : [],
    doParente ? horarios.filter((h) => !h.doProprio) : [],
  ].filter((e) => e.length > 0);
  const fortes = new Set(especies.flat().map((h) => h.id));
  const fracos = new Set(
    horarios
      .filter((h) => horas.includes(h.hora) || dias.some((d) => normalizar(h.quando).includes(d)))
      .map((h) => h.id),
  );
  if (fortes.size === 0 && fracos.size === 0) return peloServicoSoUm(t, horarios);
  if (fortes.size === 0) return fracos;
  if (fracos.size === 0) return fortes;
  const nosDois = [...fortes].filter((id) => fracos.has(id));
  if (especies.length === 1 && nosDois.length > 0) return new Set(nosDois);
  return new Set([...fortes, ...fracos]);
}

const semEspeciais = (s: string) => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
/** O nome aparece inteiro no texto, sem colar em letra ou número ("c++" e "corte" também). */
const temONome = (texto: string, nome: string) =>
  new RegExp(`(?<![a-z0-9])${semEspeciais(nome)}(?![a-z0-9])`).test(texto);

/**
 * Só o serviço ("o corte infantil"): aponta quando um horário só tem esse serviço. Vale o
 * nome mais completo citado ("corte infantil" e não "corte"); dois horários com o mesmo
 * serviço não apontam nada, e a Sofia pergunta de novo.
 */
function peloServicoSoUm(t: string, horarios: readonly HorarioParaEscolher[]): Set<string> {
  const citados = [
    ...new Set(
      horarios
        .map((h) => (h.servico ? normalizar(h.servico).trim() : ""))
        .filter((s) => s && temONome(t, s)),
    ),
  ];
  const maisCompletos = citados.filter((s) => !citados.some((o) => o !== s && o.includes(s)));
  // "o corte" vale para "Corte" e para "Corte infantil": os dois têm esse nome
  const comEle = horarios.filter(
    (h) => h.servico && maisCompletos.some((c) => temONome(normalizar(h.servico ?? ""), c)),
  );
  return comEle.length === 1 ? new Set([comEle[0].id]) : new Set();
}

/**
 * Quais dos horários listados uma mensagem do cliente aponta. A mensagem é lida por
 * trechos (sem a formatação do WhatsApp), e o trecho com "não" fica de fora ("não é o das
 * 16h" não aponta nada; em "não, o do Pedro" vale o Pedro). O que cada trecho aponta se
 * soma: "cancela o do meu filho, o meu é o das 10h" aponta os três, e a Sofia pergunta de
 * novo. Nada apontado: conjunto vazio.
 */
export function horariosApontados(
  mensagem: string,
  horarios: readonly HorarioParaEscolher[],
): Set<string> {
  const apontados = new Set<string>();
  for (const t of normalizar(mensagem.replace(/[*_~`]/g, ""))
    .split(/[,.;!?]|\bmas\b/)
    .map((x) => x.trim())
    .filter((x) => x && !/\bnao\b/.test(x))) {
    for (const id of apontadosNoTrecho(t, horarios)) apontados.add(id);
  }
  return apontados;
}

/**
 * O horário que o modelo quer remarcar ou cancelar foi apontado pelo cliente? Vale a
 * última mensagem dele que aponta algum horário: só segue se ela apontar exatamente este.
 */
export function clienteApontou(
  mensagensDoCliente: readonly string[],
  horarios: readonly HorarioParaEscolher[],
  escolhido: string,
): boolean {
  for (const texto of [...mensagensDoCliente].reverse()) {
    const apontados = horariosApontados(texto, horarios);
    if (apontados.size > 0) return apontados.size === 1 && apontados.has(escolhido);
  }
  return false;
}

/**
 * Pergunta única quando o pedido pode ser para outra pessoa que a leitura não
 * reconhece: "para o João" (nome que não é do cliente nem da equipe) ou uma relação
 * fora da lista ("pro meu chefe"). A Sofia não prepara nem recusa: pergunta uma vez.
 */
export const PERGUNTA_PARA_QUEM = "O horário é para você ou para outra pessoa?";

/** A Sofia já fez a pergunta nesta conversa (o texto exato ou a mesma ideia). */
export function jaPerguntouParaQuem(enviadas: readonly string[]): boolean {
  // a pergunta como a ferramenta devolve ou reescrita: "para você ou para outra pessoa",
  // "é seu ou de outra pessoa", "pra vc mesmo ou pra alguém"
  return enviadas.some((t) =>
    /\b(voce|vc|ti|seu|sua)\b.{0,25}\bou\b.{0,25}\b(outra pessoa|alguem|outr[oa](?! (dia|data|horario|hora|semana|mes|profissional|servico|lugar|unidade|vez)))\b/.test(
      normalizar(t),
    ),
  );
}

type MensagemDaConversa = {
  direction: string;
  body: string | null;
  created_at: string;
};

/** O pedido em curso nunca vem de mais de um dia atrás. */
const VALIDADE_DO_PEDIDO_MS = 24 * 60 * 60 * 1000;

const instantesDe = (msgs: readonly MensagemDaConversa[]) => {
  const instantes = msgs.map((m) => Date.parse(m.created_at));
  const legiveis = instantes.filter(Number.isFinite);
  return { instantes, agora: legiveis.length ? Math.max(...legiveis) : Number.NaN };
};

/**
 * Onde começam, em `msgs` (em ordem de chegada), as mensagens do último dia: nada
 * de mais de 24 horas antes da última mensagem. As mensagens do pedido (a trava do
 * texto) leem daqui: um "para minha mãe" do mesmo dia continua valendo mesmo que a
 * Sofia tenha dito outra coisa no meio. Data ilegível não corta nada.
 */
export function inicioDoDia(msgs: readonly MensagemDaConversa[]): number {
  const { instantes, agora } = instantesDe(msgs);
  let inicio = 0;
  instantes.forEach((t, i) => {
    if (agora - t > VALIDADE_DO_PEDIDO_MS) inicio = i + 1;
  });
  return inicio;
}

/** As duas frases da página, sem acento: só elas (com o link) encerram o pedido. */
const FRASES_DA_PAGINA = [
  PAGINA_AFIRMATIVA,
  PAGINA_NEUTRA,
  notaDaPaginaNoPedidoMisto("").trim(),
].map((f) => normalizar(f));

/**
 * Onde começa o pedido em curso para a pergunta "para você ou para outra pessoa?" e a
 * resposta: desde inicioDoDia e depois do que encerrou o pedido anterior:
 * - o link da página enviado (uma das duas frases de textoDaPagina, inteira);
 * - o "Pronto" do servidor, que só conta como a primeira mensagem da Sofia depois de
 *   um "sim" ao resumo (um "Pronto" do modelo em outro ponto não encerra nada);
 * - um "não" ao resumo, que fica no pedido novo ("não, esse é do meu filho").
 * Um corte errado aqui só faz perguntar de novo: as mensagens do pedido não são
 * cortadas por estes marcadores.
 */
export function inicioDoPedido(msgs: readonly MensagemDaConversa[]): number {
  const dia = inicioDoDia(msgs);
  let inicio = dia;
  let resumoAberto = false;
  let simAoResumo = false;
  msgs.forEach((m, i) => {
    if (i < dia) return;
    // sem o prefixo do áudio ("🎙️ não, é do meu filho")
    const t = normalizar(m.body ?? "").replace(/^[^a-z0-9]+/, "");
    if (m.direction !== "inbound") {
      if (FRASES_DA_PAGINA.some((f) => t.includes(f)) || (simAoResumo && /^pronto\b/.test(t))) {
        inicio = i + 1;
        resumoAberto = false;
      }
      // o resumo pode vir junto com a página (pedido misto): ele fica aberto
      if (/\bresponda \*?sim\*? para confirmar\b/.test(t)) resumoAberto = true;
      simAoResumo = false;
      return;
    }
    // o "sim" vale até a próxima mensagem da Sofia ("sim" e "obrigado" seguidos)
    if (resumoAberto && oQueConfirma(m.body).marcar) simAoResumo = true;
    else if (resumoAberto && /^(nao|n)\b/.test(t)) inicio = Math.max(inicio, i);
    resumoAberto = false;
  });
  return inicio;
}

/** "pro meu horário", "para o meu corte": coisa de quem escreve, não outra pessoa. */
const COISA_DO_PROPRIO = new Set([
  "horario",
  "horarios",
  "corte",
  "cabelo",
  "cabelos",
  "barba",
  "bigode",
  "sobrancelha",
  "sobrancelhas",
  "unha",
  "unhas",
  "pe",
  "pes",
  "mao",
  "maos",
  "rosto",
  "aniversario",
  "casamento",
  "formatura",
  "evento",
  "trabalho",
  "dia",
  "almoco",
  "atendimento",
  "agendamento",
  "pacote",
  "plano",
  "cartao",
  "pix",
]);

/** Palavras com maiúscula depois de "para" que não são gente ("para Sexta", "pra Hoje"). */
const NAO_E_NOME = new Set([
  "segunda",
  "terca",
  "quarta",
  "quinta",
  "sexta",
  "sabado",
  "domingo",
  "hoje",
  "amanha",
  "janeiro",
  "fevereiro",
  "marco",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
  "dia",
  "semana",
  "mim",
  "voce",
  "ele",
  "ela",
  "natal",
  "pascoa",
]);

const RELACAO =
  /\b(?:pra|para|pro|pros|pras)(?: (?:o|a|os|as))? (?:meu|minha|meus|minhas) ([a-z]+)/g;
const PARENTE_SO = new RegExp(`^${PARENTE}$`);
/** "para o João", "pra Maria", "pro Pedro": com maiúscula, no texto como veio. */
const NOME_PROPRIO = /(?:^|[^\p{L}])(?:[Pp]ra|[Pp]ara|[Pp]ro)(?: (?:o|a))? (\p{Lu}[\p{Ll}]+)/gu;

/**
 * O pedido recente pode ser para outra pessoa que a leitura não reconhece? Nome
 * próprio depois de "para o/a" que não é o primeiro nome de ninguém conhecido (o
 * cliente, o contato, a ficha, a equipe), ou "pro meu X" com X fora da lista de
 * parentes e das coisas do próprio. Quem escreve dizendo que também quer horário
 * ("eu e o João") não entra: aí o modelo separa os pedidos.
 */
export function pedidoAmbiguo(
  mensagens: readonly string[],
  conhecidos: readonly (string | null | undefined)[],
): boolean {
  const recentes = mensagens.slice(-MENSAGENS_DO_PEDIDO);
  if (PROPRIO.test(normalizar(recentes.join(" ")))) return false;
  return nomeiaTerceiro(recentes, conhecidos);
}

/** Algum terceiro aparece ("para ele", "pro meu chefe", "para o João" desconhecido)? */
function nomeiaTerceiro(
  recentes: readonly string[],
  conhecidos: readonly (string | null | undefined)[],
): boolean {
  const t = normalizar(recentes.join(" "));
  // "para ele/ela": pode ser outra pessoa ou o profissional; pergunta (ela/ele soltos,
  // como em "ele atende?", não contam)
  if (/\b(pra|para|pros|pras) (ele|ela|eles|elas)\b/.test(t)) return true;
  for (const m of t.matchAll(RELACAO)) {
    const x = m[1]!;
    if (!PARENTE_SO.test(x) && !COISA_DO_PROPRIO.has(x)) return true;
  }
  const primeiros = new Set(
    conhecidos.flatMap((n) => (n ? [normalizar(n).trim().split(" ")[0]!] : [])).filter(Boolean),
  );
  for (const msg of recentes) {
    for (const m of msg.matchAll(NOME_PROPRIO)) {
      const nome = normalizar(m[1]!);
      if (!primeiros.has(nome) && !NAO_E_NOME.has(nome)) return true;
    }
  }
  return false;
}

/**
 * A resposta à pergunta: "para mim" segue; "para outra pessoa" vai à página. Sem
 * resposta clara, segue como do próprio cliente (a pergunta não se repete).
 */
export function respostaParaQuem(
  depoisDaPergunta: readonly string[],
  conhecidos: readonly (string | null | undefined)[] = [],
): "eu" | "outra" | null {
  const t = normalizar(depoisDaPergunta.join(" "));
  if (/\boutra pessoa\b|\b(pra|para) (ela|ele)\b|\bnao (e|eh) (pra|para) mim\b/.test(t))
    return "outra";
  // a resposta nomeia um terceiro ("é pro João", "pra mim e pro meu chefe"): outra
  // pessoa, mesmo junto com "pra mim" (o horário do terceiro não vai para esta ficha)
  if (nomeiaTerceiro(depoisDaPergunta, conhecidos)) return "outra";
  if (/\b(pra|para) mim\b|\b(e|eh|sou) eu\b|^eu\b|\bpra mim mesm[oa]\b|\bmeu mesmo\b/.test(t))
    return "eu";
  return null;
}
