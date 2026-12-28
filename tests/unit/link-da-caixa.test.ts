import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** "Continuar por aqui": prova a caixa para quem abre, num fluxo só, por 24 horas e uma vez. */
const m = vi.hoisted(() => ({ usos: new Map<string, number>() }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: () => "segredo-de-teste-com-32-caracteres",
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string, limite: number) => {
    const n = (m.usos.get(chave) ?? 0) + 1;
    m.usos.set(chave, n);
    return { allowed: n <= limite };
  },
}));

import { lerLinkDaCaixa } from "@/lib/conta/link-da-caixa";
import { criarLinkDaCaixa, usarLinkDaCaixa } from "@/lib/conta/link-da-caixa.server";

const CAIXA = "ana@exemplo.test";
const tokenDe = (endereco: string) => endereco.split("#")[1]!;

beforeEach(() => m.usos.clear());
afterEach(() => vi.useRealTimers());

describe("link da caixa", () => {
  it("prova a caixa uma vez, e o que prova só vai depois do #", async () => {
    const endereco = await criarLinkDaCaixa("resgate", CAIXA);
    expect(new URL(endereco).pathname).toBe("/auth/recuperar-conta");
    expect(new URL(endereco).search).toBe("");
    expect(await usarLinkDaCaixa("resgate", tokenDe(endereco))).toBe(CAIXA);
    expect(await usarLinkDaCaixa("resgate", tokenDe(endereco))).toBeNull();
  });

  it("leitor automático de e-mail: ler o link não gasta", async () => {
    const token = tokenDe(await criarLinkDaCaixa("primeiro_email", CAIXA));
    expect(lerLinkDaCaixa(token)?.email).toBe(CAIXA);
    expect(m.usos.size).toBe(0);
    expect(await usarLinkDaCaixa("primeiro_email", token)).toBe(CAIXA);
  });

  it("ataque: link de um fluxo não serve no outro, e a recusa não o gasta", async () => {
    const token = tokenDe(await criarLinkDaCaixa("resgate", CAIXA));
    expect(await usarLinkDaCaixa("primeiro_email", token)).toBeNull();
    expect(await usarLinkDaCaixa("resgate", token)).toBe(CAIXA);
  });

  it("ataque: trocar o endereço, o prazo ou a assinatura invalida", async () => {
    const [base, assinatura] = tokenDe(await criarLinkDaCaixa("resgate", CAIXA)).split(".");
    const conteudo = JSON.parse(Buffer.from(base!, "base64url").toString()) as object;
    const refeito = (troca: object) =>
      `${Buffer.from(JSON.stringify({ ...conteudo, ...troca })).toString("base64url")}.${assinatura}`;
    for (const token of [
      refeito({ email: "invasor@exemplo.test" }),
      refeito({ vence: 4_000_000_000 }),
      refeito({ id: "11111111-1111-4111-8111-111111111111" }),
      `${base}.${"0".repeat(64)}`,
      `${base}.${assinatura}.x`,
      base!,
      "lixo",
      "",
    ]) {
      expect(await usarLinkDaCaixa("resgate", token)).toBeNull();
    }
    expect(m.usos.size).toBe(0);
  });

  it("vence em 24 horas", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const token = tokenDe(await criarLinkDaCaixa("resgate", CAIXA));
    vi.setSystemTime(Date.now() + 86_401_000);
    expect(await usarLinkDaCaixa("resgate", token)).toBeNull();
  });
});
