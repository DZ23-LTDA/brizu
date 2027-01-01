import { describe, expect, it } from "vitest";

import {
  nomeParaGravar,
  perguntaSeERobo,
  primeiroNomeAoProvedor,
  semIdentidade,
  somenteAPergunta,
} from "@/lib/sofia/sofia-apresentacao";

describe("pergunta sobre quem responde", () => {
  it.each([
    "Você é um robô?",
    "vc é robo",
    "é um bot?",
    "Você é uma pessoa?",
    "vc é humano mesmo?",
    "estou falando com uma máquina?",
    "tô conversando com gente?",
    "é pessoa ou robô?",
    "isso é um robô?",
    "Oi, você é um atendente?",
  ])("%s", (texto) => expect(perguntaSeERobo(texto)).toBe(true));

  it.each([
    "quero falar com uma pessoa",
    "me chama um atendente",
    "quero marcar um corte",
    "é possível remarcar?",
    "a pessoa que me atendeu foi ótima",
    "",
  ])("não é: %s", (texto) => expect(perguntaSeERobo(texto)).toBe(false));

  it.each([
    "vc é robô? quero desmarcar amanhã 14h",
    "é um robô? me transfere",
    "vc é humano? qual o preço do corte",
    "vc é robô? qual o endereço?",
    "vc é robô? aceita cartão?",
  ])("com um pedido junto, vai ao modelo: %s", (texto) => {
    expect(somenteAPergunta(texto)).toBe(false);
  });

  it.each([
    ["Maria", "Maria", "Maria Souza", "Maria Souza"],
    ["cliente", "cliente", null, "5511988887777"],
    ["João", "Maria", "Maria Souza", "João"],
  ])("nome na ficha: modelo %s", (doModelo, aoProvedor, contato, esperado) => {
    expect(nomeParaGravar(doModelo, aoProvedor, contato, "5511988887777")).toBe(esperado);
  });

  it("só a mensagem curta dispensa o modelo", () => {
    expect(somenteAPergunta("vc é robô?")).toBe(true);
    expect(
      somenteAPergunta("vc é robô? porque eu queria marcar um corte e uma barba amanhã de manhã"),
    ).toBe(false);
  });
});

describe("identidade que vai ao provedor", () => {
  it.each([
    ["Maria Aparecida Souza", "Maria"],
    ["  João ", "João"],
    ["Ana-Clara", "Ana-Clara"],
    ["5511988887777", "cliente"],
    ["💇 Studio", "cliente"],
    ["", "cliente"],
    [null, "cliente"],
  ])("nome %s → %s", (nome, esperado) => expect(primeiroNomeAoProvedor(nome)).toBe(esperado));

  it.each([
    "ligue 5511988887777",
    "ligue +55 (11) 98888-7777",
    "ligue (11) 98888.7777",
    "ligue 98888-7777",
  ])("tira o telefone de quem conversa: %s", (texto) => {
    expect(semIdentidade(texto, [], "5511988887777")).toBe("ligue [telefone]");
  });

  it("o nome completo sai mesmo escrito em minúsculas ou com espaços a mais", () => {
    expect(semIdentidade("sou maria  aparecida souza", ["Maria Aparecida Souza"], "1")).toBe(
      "sou Maria",
    );
  });

  it("outro número, datas e preços ficam", () => {
    const texto = "dia 18/12 às 14:00, R$ 50,00, outro 11 97777-6666";
    expect(semIdentidade(texto, [], "5511988887777")).toBe(texto);
  });

  it("nome completo vira o primeiro, do contato ou da ficha", () => {
    expect(semIdentidade("Olá Maria Aparecida Souza!", [null, "Maria Aparecida Souza"], "1")).toBe(
      "Olá Maria!",
    );
  });
});
