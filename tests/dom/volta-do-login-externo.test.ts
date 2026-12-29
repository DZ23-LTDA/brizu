import { beforeEach, describe, expect, it } from "vitest";
import {
  entrouEmOutraConta,
  recusaDoLoginExterno,
  saindoParaLoginExterno,
} from "@/lib/conta/volta-do-login-externo";

const FALHA = "error=server_error&error_code=unexpected_failure&error_description=x";

describe("volta do Google ou da Apple com erro (20261124003572)", () => {
  beforeEach(() => window.sessionStorage.clear());

  it.each([
    ["na busca", { search: `?${FALHA}`, hash: "" }],
    ["depois do #", { search: "?redirect=%2Fadmin", hash: `#${FALHA}` }],
  ])("o Auth recusou, com o erro %s: diz o caminho, sem o texto técnico", (_n, endereco) => {
    saindoParaLoginExterno("google");
    expect(recusaDoLoginExterno(endereco)).toBe(
      "Não foi possível entrar. Se a sua conta tem segundo fator, entre com o e-mail e a senha dela e ligue o Google em Segundo fator. Só serve o login com o mesmo e-mail da conta.",
    );
  });

  it("conta em recuperação: diz isso, e não manda ligar o login (3577)", () => {
    const hash = "#error=server_error&error_description=Database+error+granting+user";
    expect(recusaDoLoginExterno({ search: "", hash })).toMatch(/^Há uma recuperação de senha/);
  });

  it("a Apple é chamada pelo nome, uma vez só", () => {
    saindoParaLoginExterno("apple");
    expect(recusaDoLoginExterno({ search: `?${FALHA}`, hash: "" })).toContain("ligue a Apple");
    expect(window.sessionStorage.length).toBe(0);
  });

  it("quem desistiu na tela do Google, e quem só abriu o login, não vê nada", () => {
    expect(recusaDoLoginExterno({ search: "?error=access_denied", hash: "" })).toBeNull();
    expect(recusaDoLoginExterno({ search: "?redirect=%2Fadmin", hash: "" })).toBeNull();
  });
});

describe("foi ligar um login e voltou em outra conta", () => {
  beforeEach(() => window.sessionStorage.clear());
  const sessao = (id: string, method: string) => ({
    access_token: `x.${btoa(JSON.stringify({ amr: [{ method }] }))}.x`,
    user: { id },
  });

  it("diz que não ligou; na própria conta, ou por outra porta, não diz nada", () => {
    saindoParaLoginExterno("google", "ana");
    expect(entrouEmOutraConta(sessao("bia", "oauth"))).toMatch(/outro e-mail e não foi ligado/);
    expect(entrouEmOutraConta(sessao("ana", "oauth"))).toBeNull();
    expect(entrouEmOutraConta(sessao("bia", "password"))).toBeNull();
  });

  it("quem só entra com o Google não vê nada", () => {
    saindoParaLoginExterno("google");
    expect(entrouEmOutraConta(sessao("bia", "oauth"))).toBeNull();
  });
});
