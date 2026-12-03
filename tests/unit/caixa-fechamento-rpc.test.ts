import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// O fechamento do caixa tem de passar pela RPC transacional do banco
// (dz23_close_cash_session trava a sessão, recalcula e grava o esperado).
// Um UPDATE direto do cliente gravaria um esperado calculado fora da
// transação, e o papel `authenticated` nem tem UPDATE na tabela.
const fonte = readFileSync(
  resolve(__dirname, "../../src/routes/_authenticated/admin/caixa.tsx"),
  "utf8",
);

describe("Fechamento do caixa", () => {
  it("fecha pela RPC transacional", () => {
    expect(fonte).toContain('rpc("dz23_close_cash_session"');
  });

  it("não atualiza a sessão direto do cliente", () => {
    expect(fonte).not.toMatch(/from\("cash_register_sessions"\)\s*\.update/);
  });

  it("a prévia do esperado é lida só da sessão e da loja do diálogo", () => {
    expect(fonte).toMatch(/\.eq\("session_id", session\.id\)\s*\.eq\("shop_id", shopId\)/);
    expect(fonte).toMatch(/\.eq\("cash_session_id", session\.id\)\s*\.eq\("shop_id", shopId\)/);
  });
});
