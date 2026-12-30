import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DIA = 24 * 60 * 60 * 1000;

async function convite() {
  vi.resetModules();
  return import("@/lib/infra/convite-instalar");
}

describe("quando convidar para instalar", () => {
  let guardado: Map<string, string>;

  beforeEach(() => {
    guardado = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => guardado.get(k) ?? null,
      setItem: (k: string, v: string) => void guardado.set(k, v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("só depois de um horário marcado", async () => {
    const c = await convite();
    expect(c.podeConvidar()).toBe(false);
    c.registrarHorarioMarcado();
    expect(c.podeConvidar()).toBe(true);
  });

  it("fica 30 dias em silêncio, mesmo depois de recarregar", async () => {
    const antes = await convite();
    antes.registrarHorarioMarcado();
    antes.silenciarConvite();
    const c = await convite();
    expect(c.podeConvidar(Date.now() + 29 * DIA)).toBe(false);
    expect(c.podeConvidar(Date.now() + 31 * DIA)).toBe(true);
  });

  it("instalado, não volta mais", async () => {
    const c = await convite();
    c.registrarHorarioMarcado();
    c.calarConviteDeVez();
    expect(c.podeConvidar(Date.now() + 3650 * DIA)).toBe(false);
  });

  it("sem armazenamento não insiste nem quebra", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("bloqueado");
      },
      setItem: () => {
        throw new Error("bloqueado");
      },
    });
    const c = await convite();
    expect(() => c.registrarHorarioMarcado()).not.toThrow();
    expect(() => c.silenciarConvite()).not.toThrow();
    expect(c.podeConvidar()).toBe(false);
  });
});
