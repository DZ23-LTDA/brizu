/**
 * O número que a dona vê no painel tem de ser o que o cliente tem no comprovante. O lado do banco prova o
 * mesmo id em tests/sql/comprovante-quem-pagou.sql.
 */
import { describe, expect, it } from "vitest";
import { numeroDoComprovante } from "@/lib/comum/numero-do-comprovante";

describe("numeroDoComprovante", () => {
  it("o id fixo do teste de banco dá o mesmo número", () => {
    expect(numeroDoComprovante("c0ffee12-3456-4789-8abc-def012345678")).toBe("C0FFEE12");
  });

  it("maiúsculas de saída, sem hífen, 8 caracteres", () => {
    expect(numeroDoComprovante("A1b2-C3d4-e5f6")).toBe("A1B2C3D4");
    expect(numeroDoComprovante("c0ffee12-3456-4789-8abc-def012345678")).toHaveLength(8);
  });
});
