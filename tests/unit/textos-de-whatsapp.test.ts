import { describe, expect, it } from "vitest";

import { textoDoLembrete } from "@/lib/lembrete-texto";
import {
  avisoDeFaltaCobrada,
  CHAMANDO_ATENDENTE,
  codigoDeAcesso,
  conviteParaAvaliar,
  INSTABILIDADE_DA_SOFIA,
  cancelamentoDeHorario,
  cancelamentoDeVarios,
  confirmacaoDeHorario,
  confirmacaoDeSerie,
  dinheiroBR,
  ofertaDeVaga,
  pedidoDeAvaliacao,
  respostaDaAvaliacao,
  saudacao,
} from "@/lib/atendimento/mensagens-whatsapp";
import { buildGroundedServiceCatalogReply } from "@/lib/sofia/sofia-grounding";
import { textoDoSms } from "@/lib/sms/hook-sms.server";

/*
 * CONTRATO DAS MENSAGENS de WhatsApp e SMS: fazem sentido lidas por leitor de tela
 * (frase inteira, sem lacuna de nome, sem emoji no lugar de palavra, sem depender
 * de negrito ou cor), dizem como responder e onde cada endereço leva.
 */

describe("mensagens de WhatsApp ao cliente", () => {
  const SEM_NOME = [null, undefined, "", "   "];

  it("a saudação nunca deixa lacuna", () => {
    expect(saudacao("Maria")).toBe("Olá Maria!");
    expect(saudacao("Maria", ",")).toBe("Olá Maria,");
    for (const vazio of SEM_NOME) {
      expect(saudacao(vazio)).toBe("Olá!");
      expect(saudacao(vazio, ",")).toBe("Olá,");
    }
  });

  const todas = (nome: string | null) => ({
    confirmacao: confirmacaoDeHorario({ nome, loja: "Studio Bela", quando: "10/12 às 14:30" }),
    serie1: confirmacaoDeSerie({ nome, loja: "Studio Bela", datas: ["10/12 às 14:30"] }),
    serieN: confirmacaoDeSerie({
      nome,
      loja: "Studio Bela",
      datas: ["10/12 às 14:30", "17/12 às 14:30"],
    }),
    cancelamento: cancelamentoDeHorario({ nome, loja: "Studio Bela", quando: "10/12 às 14:30" }),
    cancelamentoDeVarios: cancelamentoDeVarios({
      nome,
      loja: "Studio Bela",
      horarios: [{ quando: "10/12 às 14:30" }, { quando: "17/12 às 14:30" }],
    }),
    vaga: ofertaDeVaga({ nome, servico: "Corte", quando: "10/12 às 14:30" }),
    vagaComLink: ofertaDeVaga({
      nome,
      servico: "Corte",
      quando: "10/12 às 14:30",
      link: "https://exemplo.test/agendar/studio-bela?data=2026-12-10",
    }),
    falta: avisoDeFaltaCobrada({ nome, loja: "Studio Bela", valor: 50 }),
    avaliacao: pedidoDeAvaliacao({ nome, loja: "Studio Bela" }),
    resposta: respostaDaAvaliacao({ nome, loja: "Studio Bela", resposta: "Obrigada!" }),
  });

  for (const nome of ["Maria", null] as const) {
    for (const [chave, texto] of Object.entries(todas(nome))) {
      it(`${chave} (${nome ?? "sem nome"}): frase inteira, sem lacuna nem código técnico`, () => {
        expect(texto).not.toMatch(/undefined|null|NaN|\[object|Olá !|Olá ,|[ \t]{2,}/);
        expect(texto).not.toMatch(/\bid[:=]\s*\w{8,}/i);
        expect(texto).not.toMatch(/\p{Extended_Pictographic}/u);
        expect(texto.startsWith("Olá")).toBe(true);
        expect(texto.trimEnd()).toMatch(/[.!?")]$/);
        expect(texto.length).toBeLessThanOrEqual(400);
      });
    }
  }

  it("todo caminho de resposta diz como responder", () => {
    const t = todas("Maria");
    expect(t.cancelamento).toContain("responda esta mensagem");
    expect(t.falta).toContain("Responda esta mensagem");
    // a oferta só promete o que acontece: a vaga não fica guardada para quem recebeu o aviso, e nada trata
    // um "SIM" sozinho
    expect(t.vaga).toContain("responda esta mensagem");
    expect(t.vaga).toContain("a vaga é de quem confirmar primeiro com a equipe");
    expect(t.vagaComLink).toContain("a vaga é de quem reservar primeiro");
    for (const vaga of [t.vaga, t.vagaComLink]) {
      expect(vaga).toContain("você continua na lista de espera");
      expect(vaga).not.toMatch(/\bsim\b/i);
    }
    expect(t.avaliacao).toContain("nota de 1 a 5");
  });

  it("o aviso de falta cita a referência do pagamento só quando ela existe, com rótulo", () => {
    expect(avisoDeFaltaCobrada({ nome: "Maria", valor: 50, referencia: "pi_123" })).toContain(
      "Referência do pagamento: pi_123.",
    );
    expect(todas("Maria").falta).not.toContain("Referência");
  });

  it('série sem datas não gera "0 horários"', () => {
    expect(confirmacaoDeSerie({ nome: "Ana", loja: "Studio", datas: [] })).not.toMatch(/\b0\b/);
  });

  it("dinheiro no formato brasileiro", () => {
    expect(dinheiroBR(50)).toBe("R$ 50,00");
    expect(dinheiroBR(1234.5)).toBe("R$ 1.234,50");
    expect(todas("Maria").falta).toContain("R$ 50,00");
    expect(todas("Maria").falta).not.toMatch(/R\$\s?50\.00/);
  });

  it("a avaliação explica a escala com palavras, não com figura", () => {
    expect(todas("Maria").avaliacao).toContain("5 é ótimo");
  });

  it("o texto com nome mantém o formato que já era usado", () => {
    expect(confirmacaoDeHorario({ nome: "Ana", loja: "Studio", quando: "10/12 às 14:30" })).toBe(
      "Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!",
    );
    expect(
      confirmacaoDeHorario({
        nome: "Ana",
        loja: "Studio",
        quando: "10/12 às 14:30",
        deNovo: "Agendar de novo: https://brizu.com.br/studio",
      }).split("\n"),
    ).toHaveLength(2);
  });

  it("a confirmação leva o link seguro do horário, como o lembrete (ver, remarcar ou cancelar)", () => {
    const link = "https://brizu.com.br/studio/horario#t=abc";
    const texto = confirmacaoDeHorario({
      nome: "Ana",
      loja: "Studio",
      quando: "10/12 às 14:30",
      linkDoHorario: link,
    });
    expect(texto.split("\n")).toEqual([
      "Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!",
      `Ver, remarcar ou cancelar seu horário: ${link}`,
    ]);
    // sem link (origem inválida), a mensagem fica igual à de antes
    expect(
      confirmacaoDeHorario({
        nome: "Ana",
        loja: "Studio",
        quando: "10/12 às 14:30",
        linkDoHorario: null,
      }),
    ).toBe("Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!");
  });
});

describe("confirmação de série: um link só, do primeiro horário", () => {
  const link = "https://brizu.com.br/studio/horario#t=primeiro";
  it("leva a linha do primeiro horário e a nota de que cada lembrete traz o seu", () => {
    const texto = confirmacaoDeSerie({
      nome: "Ana",
      loja: "Studio",
      datas: ["10/12 às 14:30", "17/12 às 14:30", "24/12 às 14:30"],
      linkDoPrimeiro: link,
    });
    expect(texto.split("\n")).toEqual([
      "Olá Ana! Seus 3 horários em Studio estão confirmados: 10/12 às 14:30; 17/12 às 14:30; 24/12 às 14:30. Até lá!",
      `Para remarcar ou cancelar o primeiro horário: ${link}. Cada lembrete traz o link do seu horário.`,
    ]);
  });
  it("uma data só: o link é desse horário (sem a frase do primeiro)", () => {
    expect(
      confirmacaoDeSerie({
        nome: "Ana",
        loja: "Studio",
        datas: ["10/12 às 14:30"],
        linkDoPrimeiro: link,
      }).split("\n"),
    ).toEqual([
      "Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!",
      `Para remarcar ou cancelar este horário: ${link}.`,
    ]);
  });
  it("sem link, a mensagem de série fica como antes", () => {
    expect(
      confirmacaoDeSerie({
        nome: "Ana",
        loja: "Studio",
        datas: ["10/12 às 14:30"],
        linkDoPrimeiro: null,
      }),
    ).toBe("Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!");
  });
});

describe("lembrete de horário (WhatsApp)", () => {
  const base = {
    cliente: "Ana",
    loja: { name: "Studio Bela", address: "Rua A, 10", city: "São Paulo", state: "SP" },
    quando: "amanhã",
    dataHora: "10/12 às 14:30",
    temConta: true,
    origem: "https://brizu.com.br",
    linkDoHorario: "https://brizu.com.br/horario?t=abc",
    pedirConfirmacao: true,
  };

  it("todo endereço vem depois de um rótulo que diz para onde leva", () => {
    const linhas = textoDoLembrete(base).split("\n");
    const comEndereco = linhas.filter((l) => /https?:\/\//.test(l));
    expect(comEndereco.length).toBeGreaterThanOrEqual(2);
    for (const l of comEndereco) {
      expect(l, "rótulo antes do endereço").toMatch(/^[^:]{6,}: |^[^:]{6,}\? .*: https/);
      expect(l).not.toMatch(/^https?:\/\//);
    }
  });

  it("diz como confirmar e como remarcar, com e sem o link", () => {
    const com = textoDoLembrete(base);
    expect(com).toContain("Responda 1 para confirmar");
    expect(com).toContain("responda esta mensagem");
    const sem = textoDoLembrete({ ...base, linkDoHorario: null, temConta: false });
    expect(sem).toContain("Responda esta mensagem");
  });

  it("sem nome do cliente a saudação não tem lacuna", () => {
    expect(textoDoLembrete({ ...base, cliente: null }).startsWith("Olá! Lembrete")).toBe(true);
  });
});

describe("SMS do código", () => {
  const sms = textoDoSms("123456");

  it("traz o código, o prazo e o aviso de não repassar", () => {
    expect(sms).toContain("123456");
    expect(sms).toMatch(/Vale por poucos minutos/);
    expect(sms).toMatch(/Nunca repasse/);
  });

  it("cabe num SMS só e no alfabeto GSM (sem acento nem emoji)", () => {
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(sms).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe("código de acesso, convite para avaliar e respostas fixas da Sofia", () => {
  const textos = {
    codigo: codigoDeAcesso("123456"),
    convite: conviteParaAvaliar({
      nome: "Maria da Silva",
      loja: "Studio",
      link: "https://brizu.com.br/studio#avaliar",
    }),
    conviteSemNada: conviteParaAvaliar({}),
    atendente: CHAMANDO_ATENDENTE,
    instabilidade: INSTABILIDADE_DA_SOFIA,
    catalogo: buildGroundedServiceCatalogReply([{ name: "Corte", price: 80 }]),
  };

  for (const [chave, texto] of Object.entries(textos)) {
    it(`${chave}: sem emoji, sem negrito e sem lacuna`, () => {
      expect(texto).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(texto, "negrito ou itálico do WhatsApp").not.toMatch(
        /(^|\s)[*_~][^\s*_~][^*_~\n]*[*_~](?=\s|[.,!?]|$)/,
      );
      expect(texto).not.toMatch(/undefined|null|Olá !|Oi !/);
    });
  }

  it("o código vem por extenso na frase, com o prazo e o aviso", () => {
    expect(textos.codigo).toContain("é 123456.");
    expect(textos.codigo).toMatch(/Vale por 5 minutos|Ele vale por 5 minutos/);
    expect(textos.codigo).toContain("Não compartilhe");
  });

  it("o convite usa só o primeiro nome e rotula o endereço", () => {
    expect(textos.convite.startsWith("Oi Maria!")).toBe(true);
    expect(textos.convite).toContain("Deixe sua avaliação: https://brizu.com.br/studio#avaliar");
    expect(textos.conviteSemNada.startsWith("Oi! Aqui é a Sofia, do estabelecimento.")).toBe(true);
  });
});

describe("sem o nome da loja", () => {
  it("a resposta da avaliação começa a frase com maiúscula", () => {
    expect(respostaDaAvaliacao({ nome: "Maria", resposta: "Obrigada!" })).toContain(
      "Olá Maria! O estabelecimento respondeu sua avaliação:",
    );
  });

  it("o aviso de falta fala do estabelecimento, não de uma 'empresa' anônima", () => {
    expect(avisoDeFaltaCobrada({ nome: "Maria", valor: 50 })).toContain(
      "política de faltas do estabelecimento",
    );
  });
});
