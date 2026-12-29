/** O navegador leva à tela do código quem ainda deve o segundo fator, e só quem deve. */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  destinoDepoisDoSegundoFator,
  enderecoDoSegundoFator,
  faltaSegundoFator,
  irParaSegundoFator,
} from "@/lib/conta/segundo-fator-na-entrada";

const token = (sessao?: string) => `x.${btoa(JSON.stringify({ session_id: sessao }))}.x`;
const banco = (r: { data?: unknown; error?: { message?: string } | null }) => ({
  rpc: vi.fn(async () => ({ data: null, error: null, ...r })),
});

describe("falta o segundo fator?", () => {
  it.each([
    ["a função diz que sim", { data: true }, true],
    ["conta sem segundo fator", { data: false }, false],
    ["o gancho recusou por isso", { error: { message: "falta_segundo_fator" } }, true],
    ["sessão encerrada é outra coisa", { error: { message: "sessao_encerrada" } }, false],
    ["banco fora: a página segue, e o servidor recusa", { error: { message: "x" } }, false],
  ])("%s", async (nome, resposta, quer) => {
    expect(await faltaSegundoFator(banco(resposta), token(nome))).toBe(quer);
  });

  it("pergunta uma vez por sessão; sem sessão, nenhuma", async () => {
    const b = banco({ data: false });
    await faltaSegundoFator(b, token("mesma"));
    await faltaSegundoFator(b, token("mesma"));
    await faltaSegundoFator(b, token());
    expect(b.rpc).toHaveBeenCalledTimes(1);
  });

  it("rede caída não derruba a página, e a próxima tela pergunta de novo", async () => {
    const rpc = vi.fn(async () => {
      throw new Error("rede");
    });
    await expect(faltaSegundoFator({ rpc }, token("rede"))).resolves.toBe(false);
    expect(await faltaSegundoFator(banco({ data: true }), token("rede"))).toBe(true);
  });
});

it("volta para onde a pessoa estava, ou para onde o login a levaria", () => {
  expect(enderecoDoSegundoFator({ pathname: "/admin/agenda", search: "?dia=2" })).toBe(
    "/auth/segundo-fator?redirect=%2Fadmin%2Fagenda%3Fdia%3D2",
  );
  expect(enderecoDoSegundoFator({ pathname: "/login", search: "?redirect=%2Fapp%2Fperfil" })).toBe(
    "/auth/segundo-fator?redirect=%2Fapp%2Fperfil",
  );
  expect(enderecoDoSegundoFator({ pathname: "/login", search: "" })).toBe("/auth/segundo-fator");
});

it.each([
  ["/admin/agenda?dia=2", "/admin/agenda?dia=2"],
  [undefined, "/login"],
  ["https://fora.exemplo", "/login"],
  // apontar para a própria tela recarregaria para sempre quem já conferiu
  ["/auth/segundo-fator", "/login"],
  ["/auth/segundo-fator?redirect=%2Fapp", "/login"],
  // quem confirmou o código tem acesso: o login escolhe a área
  ["/sem-acesso", "/login"],
  ["/sem-acesso-ao-carro", "/sem-acesso-ao-carro"],
])("com o código certo, %s leva a %s", (redirect, destino) => {
  expect(destinoDepoisDoSegundoFator(redirect)).toBe(destino);
});

describe("quem deve o código e está numa página com link do e-mail não o perde", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ["/auth/senha-nova", false],
    ["/auth/entrar-pelo-link", false],
    ["/reset-password", false],
    // depois do link, a exigência continua em qualquer outra tela
    ["/admin/agenda", true],
    ["/escolher-contexto", true],
    ["/login", true],
  ])("%s", (pathname, leva) => {
    const assign = vi.fn();
    vi.stubGlobal("location", { pathname, search: "", assign });
    irParaSegundoFator();
    expect(assign).toHaveBeenCalledTimes(leva ? 1 : 0);
  });
});
