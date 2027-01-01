import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const {
  devolverGorjeta,
  entregarGorjetas,
  frasesDoTotalComGorjeta,
  gorjetasDasPartes,
  lerGorjetasDaLoja,
} = await import("@/lib/financeiro/gorjetas");

const semNbsp = (t: string) => t.replace(/\u00a0/g, " ");

describe("gorjeta: o que a pessoa digita", () => {
  it("vira centavos inteiros, uma linha por profissional", () => {
    expect(
      gorjetasDasPartes([
        { profissional: "ana", forma: "pix", valor: "10,50" },
        { profissional: "bia", forma: "cash", valor: "1.000,00" },
      ]),
    ).toEqual({
      gorjetas: [
        { profissional: "ana", forma: "pix", valor_cents: 1050 },
        { profissional: "bia", forma: "cash", valor_cents: 100000 },
      ],
    });
  });

  it.each([
    [{ profissional: "", forma: "pix", valor: "10" }, /de quem é a gorjeta/],
    [{ profissional: "ana", forma: "", valor: "10" }, /como a gorjeta entrou/],
    [{ profissional: "ana", forma: "pix", valor: "" }, /valor da gorjeta/],
    [{ profissional: "ana", forma: "pix", valor: "0" }, /valor da gorjeta/],
    [{ profissional: "ana", forma: "pix", valor: "abc" }, /valor da gorjeta/],
  ])("recusa a linha incompleta %o", (parte, motivo) => {
    const r = gorjetasDasPartes([parte]);
    expect("erro" in r && r.erro).toMatch(motivo);
  });

  it("mostra quanto cobrar em cada forma, com a gorjeta separada", () => {
    const frases = frasesDoTotalComGorjeta({ pix: 10000, cash: 2000 }, [
      { profissional: "ana", forma: "pix", valor_cents: 1000 },
      { profissional: "bia", forma: "credit", valor_cents: 500 },
    ]).map(semNbsp);
    expect(frases).toEqual([
      "PIX: R$ 110,00 (R$ 100,00 + R$ 10,00 de gorjeta)",
      "Crédito: R$ 5,00 de gorjeta",
    ]);
  });

  it("sem saber a conta (cupom), não inventa o total", () => {
    const frases = frasesDoTotalComGorjeta(null, [
      { profissional: "ana", forma: "pix", valor_cents: 1000 },
    ]).map(semNbsp);
    expect(frases).toEqual(["PIX: R$ 10,00 de gorjeta, além da conta"]);
  });
});

describe("gorjeta: respostas do banco", () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("quem não é dona nem sócia recebe nulo, não um erro", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "forbidden" } });
    expect(await lerGorjetasDaLoja("loja")).toBeNull();
    rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });
    await expect(lerGorjetasDaLoja("loja")).rejects.toBeTruthy();
  });

  it.each([
    [{ ok: false, code: "CAIXA_FECHADO" }, /caixa está fechado/],
    [{ ok: false, code: "MUDOU" }, /lista mudou/],
    [{ ok: false, code: "NOVIDADE" }, /Tente de novo/],
    [null, /Tente de novo/],
  ])("entregar com %o não diz que deu certo", async (data, motivo) => {
    rpc.mockResolvedValue({ data, error: null });
    const r = await entregarGorjetas("loja", ["g1"], "cash");
    expect(!r.ok && r.mensagem).toMatch(motivo);
  });

  it("rede caída vira frase, e a repetição que já tinha dado certo é sucesso", async () => {
    rpc.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await devolverGorjeta("g1", "pix")).toMatchObject({ ok: false });
    rpc.mockResolvedValue({ data: { ok: true, repetida: true }, error: null });
    expect(await devolverGorjeta("g1", "pix")).toEqual({ ok: true });
  });
});
