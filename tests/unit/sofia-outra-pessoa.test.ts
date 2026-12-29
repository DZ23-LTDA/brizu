/**
 * R61: a regra que reconhece, pelas mensagens de quem escreve, um pedido só para
 * outra pessoa (para o caso de o modelo preparar o horário sem outra_pessoa).
 */
import { describe, expect, it } from "vitest";
import {
  inicioDoDia,
  inicioDoPedido,
  jaPerguntouParaQuem,
  clienteApontou,
  horariosApontados,
  MENSAGENS_DO_PEDIDO,
  notaDaPaginaNoPedidoMisto,
  pedidoAmbiguo,
  pedidoMisto,
  pedidoSoParaOutraPessoa,
  perguntaQualHorario,
  perguntasQualHorarioFeitas,
  PASSOU_PARA_A_EQUIPE_SEM_HORARIO,
  respostaParaQuem,
  textoDaPagina,
} from "@/lib/sofia/sofia-outra-pessoa";

describe("pedidoSoParaOutraPessoa", () => {
  it.each([
    "corte sexta 14:30 para minha mãe",
    "Eu queria agendar um corte para minha mãe",
    "quero marcar pra minha sogra sexta 15h",
    "pode marcar pro meu amigo?",
    "é pra filha",
    "é para outra pessoa",
    "marca no nome do meu cunhado",
    "quero marcar para o vovô",
    "marca para meu esposo",
    "marca no nome do filho",
    "marca para meus pais",
    "horário pros meus avós",
    "é para as minhas irmãs",
    "é para a minha parceira",
    "a gente queria marcar um corte para minha mãe",
    // a mãe de dois filhos (R61, percurso de 27/12)
    "quero corte pros meus dois filhos sábado",
    "marcar os meus 2 filhos",
    "quero marcar as crianças sábado",
    "corte das crianças",
    "é para os dois filhos",
    "vou levar a criança",
  ])("só para outra pessoa: %j", (texto) => {
    expect(pedidoSoParaOutraPessoa([texto])).toBe(true);
  });

  it.each([
    "quero marcar um corte amanhã",
    "corte para amanhã, sexta 14:30",
    "quero cortar com o Carlos, ele atende sexta 14:30?",
    "e aí amigo, quero marcar corte sexta 15h",
    "eu e meu filho, sexta 14:30",
    "eu com meu filho",
    "eu mais minha filha",
    "pra mim e pra minha mãe",
    "mim e meu irmão",
    "nós dois, eu e minha esposa",
    "pode colocar no nome do cadastro?",
    "os dois profissionais estão livres?",
    // pergunta sobre o serviço, sem pedido para alguém
    "vocês atendem os filhos?",
    "tem horário para dois?",
  ])("não é só para outra pessoa: %j", (texto) => {
    expect(pedidoSoParaOutraPessoa([texto])).toBe(false);
  });

  it("lê só as últimas mensagens", () => {
    const antigas = ["quero marcar para minha mãe"];
    const depois = Array.from({ length: MENSAGENS_DO_PEDIDO }, () => "sexta 14:30");
    expect(pedidoSoParaOutraPessoa([...antigas, ...depois])).toBe(false);
    expect(pedidoSoParaOutraPessoa([...antigas, ...depois.slice(1)])).toBe(true);
  });

  it("o texto da página é o combinado: afirmativo quando o modelo disse, neutro quando veio da leitura", () => {
    expect(textoDaPagina("https://brizu.test/agendar/x")).toBe(
      "Para marcar para outra pessoa, use a nossa página: lá você informa o nome dela. https://brizu.test/agendar/x",
    );
    expect(textoDaPagina("https://brizu.test/agendar/x", "texto")).toBe(
      "Para eu não marcar no nome errado, escolha o horário pela nossa página. Lá você diz se é para você ou para outra pessoa. https://brizu.test/agendar/x",
    );
  });
});

describe("pedidoAmbiguo: a pergunta única", () => {
  const conhecidos = ["João Silva", "Ana", "Carlos"];

  it.each([
    "corte para a Juliana sexta",
    "pro Pedro, sexta 15h",
    "quero marcar pro meu chefe",
    "é para a minha patroa",
    "corte sexta 14:30 para ele",
    "pra ela, sexta 15h",
  ])("pergunta: %j", (t) => {
    expect(pedidoAmbiguo([t], conhecidos)).toBe(true);
  });

  it.each([
    // a pessoa se chama João
    "corte sexta para o João",
    // o Carlos é da equipe
    "horário para o Carlos",
    "quero cortar com o Carlos",
    "o Carlos atende sexta? ele corta bem",
    // não é gente
    "corte para Sexta às 14h",
    "pra Hoje se der",
    // coisa do próprio
    "pro meu horário de sexta",
    "para o meu corte",
    // parente já vai à página pela outra regra
    "para minha mãe",
    // quem escreve também quer
    "eu e o Pedro, sexta",
    // nome em minúscula não é lido como nome
    "para o pedro",
  ])("não pergunta: %j", (t) => {
    expect(pedidoAmbiguo([t], conhecidos)).toBe(false);
  });
});

describe("respostaParaQuem e jaPerguntouParaQuem", () => {
  it.each([
    [["para mim"], "eu"],
    [["é pra mim mesmo"], "eu"],
    [["sou eu"], "eu"],
    [["para outra pessoa"], "outra"],
    [["é para ele"], "outra"],
    [["não é pra mim"], "outra"],
    [["sexta 14:30"], null],
    [["é pro João"], "outra"],
    [["pro meu chefe"], "outra"],
    [["com o Carlos"], null],
    [["é pra mim e pro meu chefe"], "outra"],
    [["pra mim mesmo, mas o corte é pro João"], "outra"],
    [["pra mim, com o Carlos"], "eu"],
  ])("%j → %s", (msgs, esperado) => {
    expect(respostaParaQuem(msgs, ["Ana", "Carlos"])).toBe(esperado);
  });

  it("reconhece a pergunta, mesmo reescrita pelo modelo", () => {
    expect(jaPerguntouParaQuem(["O horário é para você ou para outra pessoa?"])).toBe(true);
    expect(jaPerguntouParaQuem(["Me diz: é para você ou para outra pessoa?"])).toBe(true);
    expect(jaPerguntouParaQuem(["É pra você ou pra outra pessoa?"])).toBe(true);
    expect(jaPerguntouParaQuem(["É pra você mesmo ou pra alguém?"])).toBe(true);
    expect(jaPerguntouParaQuem(["Me confirma: o horário é seu ou de outra pessoa?"])).toBe(true);
    expect(jaPerguntouParaQuem(["Pode ser sexta ou sábado?"])).toBe(false);
    expect(jaPerguntouParaQuem(["Você prefere sexta ou outro dia?"])).toBe(false);
    expect(jaPerguntouParaQuem(["É com você ou com outro profissional?"])).toBe(false);
    expect(jaPerguntouParaQuem(["Tenho sexta 14:30"])).toBe(false);
  });
});

describe("inicioDoPedido: a pergunta e o pedido valem só para o pedido em curso", () => {
  const m = (direction: string, body: string, created_at: string) => ({
    direction,
    body,
    created_at,
  });
  const PERGUNTA = "O horário é para você ou para outra pessoa?";

  it("tudo de hoje e nada encerrado: o pedido começa no começo", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte para o João", "2026-12-02T10:00:00Z"),
        m("outbound", PERGUNTA, "2026-12-02T10:01:00Z"),
        m("inbound", "para mim", "2026-12-02T10:02:00Z"),
      ]),
    ).toBe(0);
  });

  it("mais de 24 horas: a pergunta e a resposta antigas ficam de fora", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte para o João", "2026-11-28T10:00:00Z"),
        m("outbound", PERGUNTA, "2026-11-28T10:01:00Z"),
        m("inbound", "para outra pessoa", "2026-11-28T10:02:00Z"),
        m("inbound", "corte sexta 14:30", "2026-12-02T10:00:00Z"),
      ]),
    ).toBe(3);
  });

  it("23 horas: ainda é o mesmo pedido", () => {
    expect(
      inicioDoPedido([
        m("outbound", PERGUNTA, "2026-12-01T11:00:00Z"),
        m("inbound", "para mim", "2026-12-01T11:01:00Z"),
        m("inbound", "sexta 14:30", "2026-12-02T10:00:00Z"),
      ]),
    ).toBe(0);
  });

  it.each([
    ["a página (frase afirmativa)", textoDaPagina("https://x", "modelo")],
    ["a página (frase neutra)", textoDaPagina("https://x", "texto")],
  ])("%s encerra o pedido: o seguinte começa depois", (_nome, texto) => {
    expect(
      inicioDoPedido([
        m("outbound", PERGUNTA, "2026-12-02T10:00:00Z"),
        m("inbound", "para mim", "2026-12-02T10:01:00Z"),
        m("outbound", texto, "2026-12-02T10:02:00Z"),
        m("inbound", "e um para o Pedro sexta 15h", "2026-12-02T10:03:00Z"),
      ]),
    ).toBe(3);
  });

  const RESUMO = "Confira antes de eu confirmar:\n\nEstá certo? Responda *sim* para confirmar.";
  const PRONTO = "Pronto, marcado: Corte com Carlos, R$ 50,00.";

  it("o 'Pronto' do servidor logo depois do 'sim' ao resumo encerra o pedido", () => {
    expect(
      inicioDoPedido([
        m("outbound", PERGUNTA, "2026-12-02T10:00:00Z"),
        m("inbound", "para mim", "2026-12-02T10:01:00Z"),
        m("outbound", RESUMO, "2026-12-02T10:02:00Z"),
        m("inbound", "sim", "2026-12-02T10:03:00Z"),
        m("outbound", PRONTO, "2026-12-02T10:04:00Z"),
        m("inbound", "e um para o Pedro sexta 15h", "2026-12-02T10:05:00Z"),
      ]),
    ).toBe(5);
  });

  it("'sim' e 'obrigado' seguidos: o 'Pronto' do servidor ainda encerra", () => {
    expect(
      inicioDoPedido([
        m("outbound", PERGUNTA, "2026-12-02T10:00:00Z"),
        m("inbound", "para mim", "2026-12-02T10:01:00Z"),
        m("outbound", RESUMO, "2026-12-02T10:02:00Z"),
        m("inbound", "sim", "2026-12-02T10:03:00Z"),
        m("inbound", "obrigado", "2026-12-02T10:03:30Z"),
        m("outbound", PRONTO, "2026-12-02T10:04:00Z"),
        m("inbound", "e um para o Pedro", "2026-12-02T10:05:00Z"),
      ]),
    ).toBe(6);
  });

  it("'nossa página' dito pelo modelo, fora das frases do servidor, não encerra", () => {
    expect(
      inicioDoPedido([
        m("outbound", PERGUNTA, "2026-12-02T10:00:00Z"),
        m("inbound", "para mim", "2026-12-02T10:01:00Z"),
        m("outbound", "Sim, pela nossa página você também remarca.", "2026-12-02T10:02:00Z"),
        m("inbound", "sexta 14:30", "2026-12-02T10:03:00Z"),
      ]),
    ).toBe(0);
  });

  it("inicioDoDia só corta por tempo: os marcadores não tiram nada do pedido", () => {
    const msgs = [
      m("inbound", "corte para minha mãe", "2026-12-02T10:00:00Z"),
      m("outbound", RESUMO, "2026-12-02T10:01:00Z"),
      m("inbound", "não, pode ser às 15h?", "2026-12-02T10:02:00Z"),
    ];
    expect(inicioDoDia(msgs)).toBe(0);
    expect(inicioDoPedido(msgs)).toBe(2);
    expect(
      inicioDoDia([
        m("inbound", "x", "2026-11-28T10:00:00Z"),
        m("inbound", "y", "2026-12-02T10:00:00Z"),
      ]),
    ).toBe(1);
  });

  it("um 'Pronto' do modelo sem 'sim' ao resumo não encerra nada", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte para o meu filho", "2026-12-02T10:00:00Z"),
        m("outbound", "Pronto! Tenho sexta às 14:30.", "2026-12-02T10:01:00Z"),
        m("inbound", "pode ser", "2026-12-02T10:02:00Z"),
      ]),
    ).toBe(0);
  });

  it("uma mensagem entre o resumo e o 'não' não apaga o resumo", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte sexta 14:30", "2026-12-02T10:00:00Z"),
        m("outbound", RESUMO, "2026-12-02T10:01:00Z"),
        m("outbound", "Ficou alguma dúvida?", "2026-12-02T10:02:00Z"),
        m("inbound", "não, esse é do meu filho", "2026-12-02T10:03:00Z"),
      ]),
    ).toBe(3);
  });

  it("um 'não' de outro dia não volta o início para trás", () => {
    expect(
      inicioDoPedido([
        m("outbound", RESUMO, "2026-11-28T10:00:00Z"),
        m("inbound", "não, esse é do meu filho", "2026-11-28T10:01:00Z"),
        m("inbound", "quero corte sexta 14:30", "2026-12-02T10:00:00Z"),
      ]),
    ).toBe(2);
  });

  it("data ilegível não corta nada: o contexto fica", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte para o meu filho", "data-ruim"),
        m("inbound", "sexta 14:30", "2026-12-02T10:00:00Z"),
      ]),
    ).toBe(0);
    expect(
      inicioDoPedido([m("inbound", "corte para o meu filho", "x"), m("inbound", "oi", "y")]),
    ).toBe(0);
  });

  it("um 'não' ao resumo encerra o pedido e fica no seguinte", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte sexta 14:30", "2026-12-02T10:00:00Z"),
        m(
          "outbound",
          "Confira antes de eu confirmar:\n\n*Marcar:* Corte\n\nEstá certo? Responda *sim* para confirmar.",
          "2026-12-02T10:01:00Z",
        ),
        m("inbound", "não, esse é do meu filho", "2026-12-02T10:02:00Z"),
      ]),
    ).toBe(2);
  });

  it("uma mudança ao resumo ('pode ser às 15h?') não encerra", () => {
    expect(
      inicioDoPedido([
        m("inbound", "corte sexta 14:30", "2026-12-02T10:00:00Z"),
        m("outbound", "Está certo? Responda *sim* para confirmar.", "2026-12-02T10:01:00Z"),
        m("inbound", "pode ser às 15h?", "2026-12-02T10:02:00Z"),
      ]),
    ).toBe(0);
  });
});

describe("pedidoMisto: quem escreve e outra pessoa no mesmo pedido", () => {
  it.each([
    "eu e minha filha, sábado",
    "quero corte pra mim e pros meus dois filhos sábado",
    "eu e as crianças",
    "pra mim e pra minha mãe",
  ])("misto: %j", (texto) => {
    expect(pedidoMisto([texto])).toBe(true);
  });

  it.each(["corte sexta 14:30", "para minha mãe", "meu corte sexta"])(
    "não é misto: %j",
    (texto) => {
      expect(pedidoMisto([texto])).toBe(false);
    },
  );
});

describe("perguntaQualHorario e horariosApontados: a Sofia nunca escolhe sozinha", () => {
  const MEU = {
    id: "meu",
    quando: "sexta-feira, 26/12/2098 às 14:30",
    hora: "14:30",
    servico: "Corte",
    para: "para você",
    atendido: null,
    doProprio: true,
  };
  const DO_PEDRO = {
    id: "pedro",
    quando: "sexta-feira, 26/12/2098 às 16:00",
    hora: "16:00",
    servico: "Corte infantil",
    para: "para Pedro",
    atendido: "Pedro",
    doProprio: false,
  };
  const DA_LIA = {
    id: "lia",
    quando: "sábado, 27/12/2098 às 10:00",
    hora: "10:00",
    servico: null,
    para: "para Lia",
    atendido: "Lia",
    doProprio: false,
  };
  const LISTA = [MEU, DO_PEDRO, DA_LIA];

  it("só o serviço: nome inteiro, sem colar em outra palavra, e nome igual em dois não aponta", () => {
    const com = (id: string, servico: string) => ({ ...MEU, id, servico });
    // "C++" casa inteiro; "Cortex" não é "corte"
    expect([...horariosApontados("o c++", [com("a", "C++"), com("b", "Corte")])]).toEqual(["a"]);
    expect([...horariosApontados("o corte", [com("a", "Cortex"), com("b", "Corte")])]).toEqual([
      "b",
    ]);
    // o nome citado está inteiro nos dois serviços: não escolhe
    expect(
      horariosApontados("o corte infantil", [
        com("a", "Corte infantil"),
        com("b", "Corte infantil premium"),
      ]).size,
    ).toBe(0);
  });

  it("na segunda vez, a mesma lista pedindo o número; a contagem lê as duas formas", () => {
    const segunda = perguntaQualHorario(LISTA, 2);
    expect(segunda.split("\n")[0]).toBe(
      "Ainda não sei qual horário. Responda com o número: 1, 2 ou 3.",
    );
    expect(segunda.split("\n").slice(1)).toEqual(perguntaQualHorario(LISTA).split("\n").slice(1));
    expect(perguntasQualHorarioFeitas([perguntaQualHorario(LISTA), "Pronto!", segunda, "oi"])).toBe(
      2,
    );
    expect(perguntasQualHorarioFeitas(["Qual horário fica melhor para você?"])).toBe(0);
    // depois de passar para a equipe, o pedido seguinte recomeça a contagem
    expect(
      perguntasQualHorarioFeitas([
        perguntaQualHorario(LISTA),
        segunda,
        `${PASSOU_PARA_A_EQUIPE_SEM_HORARIO} Já chamei alguém.`,
        perguntaQualHorario(LISTA),
      ]),
    ).toBe(1);
    // a pergunta que foi junto no resumo de uma proposta também conta
    expect(perguntasQualHorarioFeitas([`*Agendar:* Corte\n\n${perguntaQualHorario(LISTA)}`])).toBe(
      1,
    );
  });

  it("cada linha traz dia, hora, serviço e para quem", () => {
    expect(perguntaQualHorario(LISTA)).toBe(
      "Você tem mais de um horário marcado. Qual deles?\n1. sexta-feira, 26/12/2098 às 14:30: Corte, para você\n2. sexta-feira, 26/12/2098 às 16:00: Corte infantil, para Pedro\n3. sábado, 27/12/2098 às 10:00: Atendimento, para Lia",
    );
  });

  it.each([
    ["o 2", ["pedro"]],
    ["2", ["pedro"]],
    ["a opção 2", ["pedro"]],
    ["o segundo", ["pedro"]],
    ["o último", ["lia"]],
    ["o do Pedro, para as 17h", ["pedro"]],
    ["cancela o da lia", ["lia"]],
    ["o meu", ["meu"]],
    ["remarca o meu horário", ["meu"]],
    ["o das 16h", ["pedro"]],
    ["o de sábado", ["lia"]],
    ["o de sexta", ["meu", "pedro"]],
    ["o da sexta", ["meu", "pedro"]],
    // o trecho com "não" fica de fora; o resto vale
    ["não, o das 16h", ["pedro"]],
    ["o meu, não o do Pedro", ["meu"]],
    // o parente sem nome aponta os horários de terceiros; com o nome, só aquele
    ["o do meu filho", ["pedro", "lia"]],
    ["o da minha filha Lia", ["lia"]],
    // a hora do horário atual estreita o que foi identificado, inclusive com negrito
    ["o do meu filho o das 16h", ["pedro"]],
    ["o de sexta o meu", ["meu"]],
    ["o *das* 16h", ["pedro"]],
    ["o 2 por favor", ["pedro"]],
    // identificou um, a hora aponta outro: valem os dois, a Sofia pergunta de novo
    ["o meu e o das 16h", ["meu", "pedro"]],
    // só o serviço, e um horário só tem esse serviço (o nome mais completo vale)
    ["o corte infantil", ["pedro"]],
    // duas espécies no mesmo trecho (sem vírgula): a hora não escolhe entre elas
    ["cancela o do meu filho o meu é o das 10h", ["meu", "pedro", "lia"]],
    ["cancela o do meu filho a Lia é o de sábado", ["pedro", "lia"]],
    // dois apontados: clienteApontou não aceita nenhum, a Sofia pergunta de novo
    ["cancela o do meu filho, o meu é o das 10h", ["meu", "pedro", "lia"]],
  ])("%j aponta %j", (texto, esperado) => {
    expect([...horariosApontados(texto, LISTA)].sort()).toEqual([...esperado].sort());
  });

  it.each([
    ["ok"],
    ["sim"],
    ["pode ser"],
    ["quero remarcar"],
    ["não é o das 16h"],
    ["não quero o do Pedro"],
    // número solto não é posição na lista
    ["pode ser dia 2?"],
    ["são 2 cortes"],
    ["o 2 de janeiro"],
    ["cancela o de 2/1"],
    ["ele tem 3 anos"],
    ["o 2 horários que tenho"],
    // a hora e o dia NOVOS não apontam o horário atual
    ["remarca para as 16h"],
    ["passa para sábado"],
    ["quero mudar para um horário de 16h"],
    // o serviço de dois horários não aponta nenhum
    ["o corte"],
  ])("%j não aponta nenhum", (texto) => {
    expect(horariosApontados(texto, LISTA).size).toBe(0);
  });

  it("vale a última mensagem que aponta: só segue se for exatamente o escolhido", () => {
    expect(clienteApontou(["quero remarcar", "o do Pedro"], LISTA, "pedro")).toBe(true);
    // o cliente apontou o Pedro, o modelo escolheu outro: pergunta de novo
    expect(clienteApontou(["o do Pedro"], LISTA, "meu")).toBe(false);
    // "ok" depois da pergunta não aponta nada: vale o pedido de antes, que também não apontava
    expect(clienteApontou(["quero remarcar", "ok"], LISTA, "pedro")).toBe(false);
    // dois apontados: ainda não está escolhido
    expect(clienteApontou(["o de sexta"], LISTA, "pedro")).toBe(false);
    // a última que aponta decide, mesmo com outra antes
    expect(clienteApontou(["o da Lia", "não, o das 16h"], LISTA, "pedro")).toBe(true);
  });
});

describe("inicioDoPedido com a página junto do resumo (pedido misto)", () => {
  const m = (direction: string, body: string, created_at: string) => ({
    direction,
    body,
    created_at,
  });
  const RESUMO_COM_PAGINA = `Confira antes de eu confirmar:\n\n*Marcar para você:* Corte\n\n${notaDaPaginaNoPedidoMisto("https://brizu.test/agendar/x")}\n\nEstá certo? Responda *sim* para confirmar.`;

  it("a página encerra o pedido e o resumo fica aberto: o 'não' seguinte vale", () => {
    expect(
      inicioDoPedido([
        m("inbound", "eu e minha filha sábado", "2026-12-02T10:00:00Z"),
        m("outbound", RESUMO_COM_PAGINA, "2026-12-02T10:01:00Z"),
        m("inbound", "não, pode ser às 15h? e para mim só", "2026-12-02T10:02:00Z"),
      ]),
    ).toBe(2);
  });

  it("o 'sim' a esse resumo e o 'Pronto' do servidor encerram o pedido", () => {
    expect(
      inicioDoPedido([
        m("inbound", "eu e minha filha sábado", "2026-12-02T10:00:00Z"),
        m("outbound", RESUMO_COM_PAGINA, "2026-12-02T10:01:00Z"),
        m("inbound", "sim", "2026-12-02T10:02:00Z"),
        m("outbound", "Pronto! Marquei.", "2026-12-02T10:03:00Z"),
        m("inbound", "e outro para o João", "2026-12-02T10:04:00Z"),
      ]),
    ).toBe(4);
  });
});
