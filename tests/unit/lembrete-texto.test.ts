import { describe, expect, it } from "vitest";
import { textoDoLembrete } from "@/lib/lembrete-texto";

/*
 * G6, item 10: o lembrete de 24 h e de 2 h leva como chegar (mapa da loja) e
 * como remarcar. Quem tem conta remarca em /app; quem não tem responde a mensagem.
 */
const base = {
  cliente: "Ana",
  quando: "amanhã",
  dataHora: "10/12 às 14:30",
  origem: "https://brizu.com.br",
};

describe("textoDoLembrete", () => {
  it("cliente com conta: mapa pelas coordenadas e link de remarcar em /app", () => {
    const texto = textoDoLembrete({
      ...base,
      temConta: true,
      loja: { name: "Studio Bela", latitude: -15.75, longitude: -48.27, address: "Rua 1" },
    });
    expect(texto).toBe(
      [
        "Olá Ana! Lembrete: você tem horário em Studio Bela amanhã (10/12 às 14:30).",
        "Como chegar: https://www.google.com/maps/dir/?api=1&destination=-15.75%2C-48.27",
        "Precisa remarcar ou cancelar? Pelo app: https://brizu.com.br/app, ou responda esta mensagem.",
        "Te esperamos!",
      ].join("\n"),
    );
  });

  it("sem coordenadas: mapa pelo endereço escrito", () => {
    const texto = textoDoLembrete({
      ...base,
      temConta: true,
      loja: { name: "Studio", address: "Rua 1, 20", neighborhood: "Centro", city: "Águas Lindas" },
    });
    expect(texto).toContain(
      `Como chegar: https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent("Rua 1, 20, Centro, Águas Lindas")}`,
    );
  });

  it("cliente sem conta: responde a mensagem, sem link que exigiria entrar", () => {
    const texto = textoDoLembrete({ ...base, temConta: false, loja: { name: "Studio" } });
    expect(texto).toContain("Precisa remarcar ou cancelar? Responda esta mensagem.");
    expect(texto).not.toContain("/app");
  });

  it("sem origem configurada: também orienta responder a mensagem", () => {
    const texto = textoDoLembrete({ ...base, origem: null, temConta: true, loja: { name: "S" } });
    expect(texto).toContain("Responda esta mensagem.");
  });

  it("loja sem endereço nem coordenadas: sem linha de mapa; (0,0) não conta como local", () => {
    const sem = textoDoLembrete({ ...base, temConta: true, loja: { name: "S" } });
    const zero = textoDoLembrete({
      ...base,
      temConta: true,
      loja: { name: "S", latitude: 0, longitude: 0 },
    });
    expect(sem).not.toContain("Como chegar");
    expect(zero).not.toContain("Como chegar");
  });

  it("diz só o primeiro nome: o número pode ser de outra pessoa agora", () => {
    const texto = textoDoLembrete({
      ...base,
      cliente: " Ana Maria de Souza ",
      temConta: true,
      loja: null,
    });
    expect(texto).toContain("Olá Ana! Lembrete");
    expect(texto).not.toMatch(/Maria|Souza/);
  });

  it("sem nome da loja nem do cliente: saudação limpa, sem 'Olá !'", () => {
    const texto = textoDoLembrete({ ...base, cliente: "  ", temConta: false, loja: null });
    expect(texto.split("\n")[0]).toBe(
      "Olá! Lembrete: você tem horário no estabelecimento amanhã (10/12 às 14:30).",
    );
  });

  it("origem com barra no fim não gera '//app'", () => {
    const texto = textoDoLembrete({
      ...base,
      origem: "https://brizu.com.br/",
      temConta: true,
      loja: { name: "S" },
    });
    expect(texto).toContain("Pelo app: https://brizu.com.br/app,");
  });
});

describe("lembrete com o link do horário", () => {
  const link = "https://brizu.com.br/horario#t=abc";
  const com = (temConta: boolean) =>
    textoDoLembrete({ ...base, temConta, linkDoHorario: link, loja: { name: "Studio" } });

  it.each([
    [true, "Pelo app: https://brizu.com.br/app, ou responda esta mensagem."],
    [false, "Ou responda esta mensagem."],
  ])("o link vale para todos (tem conta: %s)", (temConta, segunda) => {
    const linhas = com(temConta).split("\n");
    const i = linhas.indexOf(`Ver, remarcar ou cancelar seu horário: ${link}`);
    expect(i).toBeGreaterThan(0);
    expect(linhas[i + 1]).toBe(segunda);
  });
});

describe("lembrete de quem pode ter herdado o número (3278)", () => {
  it("sem nome, sem link, sem app e sem 'agendar de novo'; o lembrete continua", () => {
    const texto = textoDoLembrete({
      ...base,
      cliente: "Maria Antiga",
      loja: null,
      aConferir: true,
      temConta: true,
      origem: "https://brizu.teste",
      linkDoHorario: "https://brizu.teste/horario#t=abc",
      deNovo: "Agendar de novo: https://brizu.teste/x",
    });
    expect(texto).toMatch(/^Olá! Lembrete: você tem horário no estabelecimento /);
    expect(texto).toContain("responda esta mensagem");
    expect(texto).not.toMatch(/Maria|#t=|\/app|Agendar de novo/);
  });
});
