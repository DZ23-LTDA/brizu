import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ABAS_DO_CLIENTE,
  temTiposDeTransicao,
  tiposDaTransicao,
} from "@/lib/infra/transicao-de-tela";

const comMenosMovimento = (matches: boolean) =>
  vi.stubGlobal("window", { matchMedia: () => ({ matches }) });

const em = (pathname: string, indice = 0) => ({ pathname, state: { __TSR_index: indice } });

describe("transição entre as telas da conta do cliente", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("avança para a aba da direita e volta para a da esquerda", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao(em("/app"), em("/app/agendar"))).toEqual(["frente"]);
    expect(tiposDaTransicao(em("/app/perfil"), em("/app/historico/"))).toEqual(["tras"]);
  });

  it("trata tela de dentro como avanço e a saída dela como volta", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao(em("/app/pacotes"), em("/app/pagamento/sucesso"))).toEqual(["frente"]);
    expect(tiposDaTransicao(em("/app/pontos"), em("/app"))).toEqual(["tras"]);
  });

  it("voltar no histórico é sempre volta, mesmo para uma aba à direita ou tela de dentro", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao(em("/app", 2), em("/app/perfil", 1))).toEqual(["tras"]);
    expect(tiposDaTransicao(em("/app/fidelidade", 3), em("/app/pontos", 2))).toEqual(["tras"]);
    expect(tiposDaTransicao(em("/app/pontos", 5), em("/app/pagamento/sucesso", 4))).toEqual([
      "tras",
    ]);
  });

  it("sem o índice do histórico vale a ordem das abas", () => {
    comMenosMovimento(false);
    const semIndice = { pathname: "/app/perfil" };
    expect(tiposDaTransicao(em("/app", 2), semIndice)).toEqual(["frente"]);
    expect(tiposDaTransicao(semIndice, em("/app", 2))).toEqual(["tras"]);
  });

  it("não anima a primeira tela, a mesma tela nem o que está fora da conta", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao(undefined, em("/app"))).toBe(false);
    expect(tiposDaTransicao(em("/app/"), em("/app"))).toBe(false);
    expect(tiposDaTransicao(em("/app"), em("/login"))).toBe(false);
    expect(tiposDaTransicao(em("/"), em("/app"))).toBe(false);
    expect(tiposDaTransicao(em("/aplicativo"), em("/app"))).toBe(false);
  });

  it("não anima para quem pede menos movimento", () => {
    comMenosMovimento(true);
    expect(tiposDaTransicao(em("/app"), em("/app/agendar"))).toBe(false);
  });

  it("só liga a transição em navegador com tipos de transição", () => {
    expect(temTiposDeTransicao()).toBe(false);
    vi.stubGlobal("window", {});
    expect(temTiposDeTransicao()).toBe(false);
    vi.stubGlobal("window", { CSS: { supports: () => true } });
    expect(temTiposDeTransicao()).toBe(true);
  });

  it("usa a mesma ordem da barra de abas", () => {
    const layout = readFileSync("src/routes/_authenticated/app/route.tsx", "utf8");
    const nav = layout.slice(layout.indexOf("const NAV = ["), layout.indexOf("function Client"));
    expect([...nav.matchAll(/to: "([^"]+)"/g)].map((m) => m[1])).toEqual(ABAS_DO_CLIENTE);
  });
});
