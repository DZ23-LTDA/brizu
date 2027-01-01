import { describe, expect, it } from "vitest";
import {
  avisoDeRemocao,
  dataCurta,
  mascararEmail,
  mensagemDoErroDoNavegador,
  nomeSugeridoDoAparelho,
  tipoDaChave,
} from "@/lib/conta/passkeys-tela";
import { loginRecente, LOGIN_RECENTE_SEGUNDOS, ultimoLogin } from "@/lib/conta/login-recente";

describe("textos do cartão de passkeys (R111)", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone"],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 9)", "Celular Android"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)", "Mac"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Computador Windows"],
    ["", "Meu aparelho"],
  ])("nome sugerido de %j", (ua, nome) => {
    expect(nomeSugeridoDoAparelho(ua)).toBe(nome);
  });

  it.each([
    ["joana.silva@gmail.com", "jo***@gmail.com"],
    ["ab@x.com", "a***@x.com"],
    ["a@x.com", "a***@x.com"],
    ["sem-arroba", "seu e-mail"],
  ])("máscara de %j", (email, saida) => {
    expect(mascararEmail(email)).toBe(saida);
  });

  it("aviso da última passkey explica como entrar depois, sem o e-mail inteiro", () => {
    const t = avisoDeRemocao(true, "joana.silva@gmail.com");
    expect(t).toContain("última chave de acesso");
    expect(t).toContain("jo***@gmail.com");
    expect(t).not.toContain("joana.silva");
    expect(avisoDeRemocao(false, "joana.silva@gmail.com")).not.toContain("última");
  });

  it.each([
    [["internal", "hybrid"], "Neste tipo de aparelho"],
    [["hybrid"], "No celular"],
    [["usb", "nfc"], "Chave física"],
    [[], "Tipo não informado"],
  ])("onde está a chave %j", (transportes, texto) => {
    expect(tipoDaChave(transportes)).toBe(texto);
  });

  it("data inválida não vira 'Invalid Date'", () => {
    expect(dataCurta("nada")).toBe("");
    expect(dataCurta("2026-12-01T13:00:00Z")).toMatch(/2026/);
  });

  it("erros do navegador traduzidos", () => {
    expect(mensagemDoErroDoNavegador({ name: "NotAllowedError" })).toMatch(/cancelado/);
    expect(mensagemDoErroDoNavegador({ name: "NotAllowedError" })).toMatch(/código novo/);
    expect(mensagemDoErroDoNavegador({ name: "InvalidStateError" })).toMatch(
      /já tem uma chave de acesso/,
    );
    // pedir outro código não resolve aparelho já cadastrado
    expect(mensagemDoErroDoNavegador({ name: "InvalidStateError" })).not.toMatch(/código novo/);
    expect(mensagemDoErroDoNavegador(new Error("qualquer"))).toMatch(/Tente de novo/);
  });
});

describe("login recente", () => {
  const agora = 1_800_000_000_000;
  const em = (s: number) => ({ amr: [{ timestamp: agora / 1000 - s }] });
  it("até 15 min vale; depois não; sem amr não", () => {
    expect(loginRecente(em(LOGIN_RECENTE_SEGUNDOS), agora)).toBe(true);
    expect(loginRecente(em(LOGIN_RECENTE_SEGUNDOS + 1), agora)).toBe(false);
    expect(loginRecente({}, agora)).toBe(false);
    expect(loginRecente({ amr: [{ timestamp: "ontem" }] }, agora)).toBe(false);
  });
  it("vale o login mais recente do amr", () => {
    expect(ultimoLogin({ amr: [{ timestamp: 10 }, { timestamp: 30 }, { timestamp: 20 }] })).toBe(
      30,
    );
  });
});
