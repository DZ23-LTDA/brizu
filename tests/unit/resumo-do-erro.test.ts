import { describe, expect, it } from "vitest";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

describe("resumoDoErro", () => {
  it("Error de rede: tipo e mensagem (não vira {})", () => {
    expect(resumoDoErro(new TypeError("Failed to fetch"))).toEqual({
      tipo: "TypeError",
      message: "Failed to fetch",
    });
  });

  it("Error com código (como o PostgrestError do supabase-js): guarda o código", () => {
    const e = Object.assign(new Error("permission denied for table commissions"), {
      code: "42501",
      details: "linha com dado que não deve ir ao log",
    });
    expect(resumoDoErro(e)).toEqual({
      tipo: "Error",
      message: "permission denied for table commissions",
      code: "42501",
    });
  });

  it("objeto de erro simples: mensagem e código, nada além", () => {
    expect(
      resumoDoErro({ message: "JWT expired", code: "PGRST301", hint: "x", details: "y" }),
    ).toEqual({ tipo: "objeto", message: "JWT expired", code: "PGRST301" });
  });

  it("valores sem forma de erro", () => {
    expect(resumoDoErro("caiu")).toEqual({ tipo: "string", message: "caiu" });
    expect(resumoDoErro(undefined)).toEqual({ tipo: "undefined", message: "undefined" });
    expect(resumoDoErro({})).toEqual({ tipo: "objeto", message: "sem mensagem" });
  });
});
