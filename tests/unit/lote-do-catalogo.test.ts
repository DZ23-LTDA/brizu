// R58 F0.3: o pedido de um lote ao banco, com e sem a migração do cursor (3150).
import { describe, expect, it, vi } from "vitest";
import { pedirLoteDoCatalogo } from "@/lib/loja/lote-do-catalogo";

const LOTE = { items: [{ id: 1 }], total: 40, tem_mais: true, proximo_cursor: "c2" };
const ok = (data: unknown) => ({ data, error: null });
const erro = (code: string, message: string) => ({ data: null, error: { code, message } });

describe("pedirLoteDoCatalogo", () => {
  it("primeiro lote: não manda o parâmetro do cursor, e o total não sai do servidor", async () => {
    const pedir = vi.fn().mockResolvedValue(ok(LOTE));
    expect(await pedirLoteDoCatalogo(pedir, undefined)).toEqual({
      items: [{ id: 1 }],
      tem_mais: true,
      proximo_cursor: "c2",
    });
    expect(pedir.mock.calls).toEqual([[{}]]);
  });

  it("lote seguinte: manda o cursor recebido", async () => {
    const pedir = vi.fn().mockResolvedValue(ok({ ...LOTE, tem_mais: false, proximo_cursor: null }));
    const lote = await pedirLoteDoCatalogo(pedir, "c2");
    expect(lote).toEqual({ items: [{ id: 1 }], tem_mais: false, proximo_cursor: null });
    expect(pedir.mock.calls).toEqual([[{ _cursor: "c2" }]]);
  });

  it("cursor de outra busca, ou velho: recomeça do primeiro lote, uma vez só", async () => {
    const pedir = vi
      .fn()
      .mockResolvedValueOnce(erro("22023", "cursor_invalido"))
      .mockResolvedValueOnce(ok(LOTE));
    expect(await pedirLoteDoCatalogo(pedir, "velho")).toMatchObject({
      recomecou: true,
      proximo_cursor: "c2",
    });
    expect(pedir.mock.calls).toEqual([[{ _cursor: "velho" }], [{}]]);
  });

  it("o recomeço também falha: null, sem terceiro pedido", async () => {
    const pedir = vi.fn().mockResolvedValue(erro("22023", "cursor_invalido"));
    expect(await pedirLoteDoCatalogo(pedir, "velho")).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["outro 22023", erro("22023", "data_invalida")],
    ["tempo esgotado", erro("57014", "canceling statement")],
    ["resposta sem dado nem erro", ok(null)],
  ])("%s: null, sem recomeçar", async (_caso, resposta) => {
    const pedir = vi.fn().mockResolvedValue(resposta);
    expect(await pedirLoteDoCatalogo(pedir, "c2")).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it("banco anterior à 3150: sem cursor para pedir, e só diz que acabou quando acabou", async () => {
    const lote = (total: number) =>
      pedirLoteDoCatalogo(async () => ok({ items: [{ id: 1 }], total }), undefined);
    expect(await lote(40)).toEqual({ items: [{ id: 1 }], tem_mais: true, proximo_cursor: null });
    expect(await lote(1)).toEqual({ items: [{ id: 1 }], tem_mais: false, proximo_cursor: null });
  });
});
