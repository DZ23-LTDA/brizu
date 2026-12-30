import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ABAS_DO_CLIENTE,
  temTiposDeTransicao,
  tiposDaTransicao,
} from "@/lib/infra/transicao-de-tela";

const comMenosMovimento = (matches: boolean) =>
  vi.stubGlobal("window", { matchMedia: () => ({ matches }) });

describe("transição entre as telas da conta do cliente", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("avança para a aba da direita e volta para a da esquerda", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao("/app", "/app/agendar")).toEqual(["frente"]);
    expect(tiposDaTransicao("/app/perfil", "/app/historico/")).toEqual(["tras"]);
  });

  it("trata tela de dentro como avanço e a saída dela como volta", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao("/app/pacotes", "/app/pagamento/sucesso")).toEqual(["frente"]);
    expect(tiposDaTransicao("/app/pontos", "/app")).toEqual(["tras"]);
  });

  it("não anima a primeira tela, a mesma tela nem o que está fora da conta", () => {
    comMenosMovimento(false);
    expect(tiposDaTransicao(undefined, "/app")).toBe(false);
    expect(tiposDaTransicao("/app/", "/app")).toBe(false);
    expect(tiposDaTransicao("/app", "/login")).toBe(false);
    expect(tiposDaTransicao("/", "/app")).toBe(false);
    expect(tiposDaTransicao("/aplicativo", "/app")).toBe(false);
  });

  it("não anima para quem pede menos movimento", () => {
    comMenosMovimento(true);
    expect(tiposDaTransicao("/app", "/app/agendar")).toBe(false);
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
