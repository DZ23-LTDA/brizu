import { describe, it, expect } from "vitest";
import { parseBookRpcResponse } from "@/lib/booking-rpc-result";

describe("parseBookRpcResponse", () => {
  it("ok=true → success com appointmentId", () => {
    const res = parseBookRpcResponse([{ ok: true, appointment_id: "ap-1", error: null }], null);
    expect(res).toEqual({ ok: true, appointmentId: "ap-1", professionalId: null });
  });

  it("aceita objeto único (não-array) como retorno da RPC", () => {
    const res = parseBookRpcResponse(
      { ok: true, appointment_id: "ap-2", error: null, professional_id: "pro-9" },
      null,
    );
    expect(res).toEqual({ ok: true, appointmentId: "ap-2", professionalId: "pro-9" });
  });

  it("ok=false com error=slot_taken → narrow para slot_taken", () => {
    const res = parseBookRpcResponse(
      [{ ok: false, appointment_id: null, error: "slot_taken" }],
      null,
    );
    expect(res).toEqual({ ok: false, error: "slot_taken", rawError: "slot_taken" });
  });

  it("ok=false com error=blocked → narrow para blocked", () => {
    const res = parseBookRpcResponse([{ ok: false, appointment_id: null, error: "blocked" }], null);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("blocked");
  });

  it("ok=false com error=client_create_failed → narrow", () => {
    const res = parseBookRpcResponse(
      [{ ok: false, appointment_id: null, error: "client_create_failed" }],
      null,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("client_create_failed");
  });

  it("ok=false com error desconhecido → book_failed (preserva rawError)", () => {
    const res = parseBookRpcResponse(
      [{ ok: false, appointment_id: null, error: "weird_db_state" }],
      null,
    );
    expect(res).toEqual({ ok: false, error: "book_failed", rawError: "weird_db_state" });
  });

  it("erro Postgres com appointments_no_overlap → mapeia como slot_taken (race condition)", () => {
    const res = parseBookRpcResponse(null, {
      message: 'conflicting key value violates exclusion constraint "appointments_no_overlap"',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("slot_taken");
  });

  it("erro Postgres genérico → book_failed com a mensagem original", () => {
    const res = parseBookRpcResponse(null, { message: "deadlock detected" });
    // sem linha de resposta: falha temporária (não recusa do pedido)
    expect(res).toEqual({
      ok: false,
      error: "book_failed",
      rawError: "deadlock detected",
      temporario: true,
    });
  });

  it("resposta vazia (array vazio) → book_failed empty_response", () => {
    const res = parseBookRpcResponse([], null);
    expect(res).toEqual({
      ok: false,
      error: "book_failed",
      rawError: "empty_response",
      temporario: true,
    });
  });

  it("erro permanente do Postgres (check, dado inválido) não é temporário", () => {
    for (const code of ["23514", "22P02", "42501", "P0001"]) {
      const res = parseBookRpcResponse(null, { message: "x", code });
      expect(res).toEqual({ ok: false, error: "book_failed", rawError: "x" });
    }
  });

  it("erro transitório do Postgres (deadlock, timeout, conexão) é temporário", () => {
    for (const code of ["40P01", "40001", "57014", "08006", "55P03", "53300"]) {
      const res = parseBookRpcResponse(null, { message: "x", code });
      expect(res).toMatchObject({ temporario: true });
    }
  });

  it("recusa com código na linha (ex.: outside_business_hours) não é temporária", () => {
    const res = parseBookRpcResponse(
      [{ ok: false, appointment_id: null, error: "outside_business_hours" }],
      null,
    );
    expect(res).toEqual({ ok: false, error: "book_failed", rawError: "outside_business_hours" });
  });

  it("ok=true sem appointment_id → trata como book_failed (contrato quebrado)", () => {
    const res = parseBookRpcResponse([{ ok: true, appointment_id: null, error: null }], null);
    expect(res.ok).toBe(false);
  });
});
