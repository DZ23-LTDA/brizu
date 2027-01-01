/**
 * R64 (LGPD): apagar da newsletter a pedido. A conta que age é a da sessão, a dona da plataforma é conferida
 * ANTES do banco, e o e-mail nunca vai para o log. A regra no banco está em tests/sql/descarte-do-que-venceu.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), dona: vi.fn(), log: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: m.log } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: m.dona }));

import {
  apagarDaNewsletter,
  contarNaNewsletter,
  NEWSLETTER_FALHOU,
  NEWSLETTER_SEM_PERMISSAO,
} from "@/lib/lgpd/newsletter.functions";

const chamar = (fn: unknown, email: string) =>
  (fn as (a: unknown) => Promise<{ linhas: number }>)({
    data: { email },
    context: { userId: "dona-1", claims: {} },
  });

beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: 1, error: null });
  m.dona.mockReset().mockResolvedValue(undefined);
  m.log.mockReset();
});

describe("newsletter: apagar a pedido", () => {
  it.each([
    [contarNaNewsletter, true],
    [apagarDaNewsletter, false],
  ])("manda a conta da sessão e só conta ou apaga conforme o pedido", async (fn, soContar) => {
    expect(await chamar(fn, " Leitora@Exemplo.com ")).toEqual({ linhas: 1 });
    expect(m.rpc).toHaveBeenCalledWith("lgpd_apagar_da_newsletter", {
      _ator_id: "dona-1",
      _email: "leitora@exemplo.com",
      _so_contar: soContar,
    });
  });

  it.each([
    ["Forbidden: super_admin only", NEWSLETTER_SEM_PERMISSAO],
    ["mfa_required", "mfa_required"],
    ["rede caiu", NEWSLETTER_FALHOU],
  ])("conferência da dona recusou (%s): nada chega ao banco", async (erro, mensagem) => {
    m.dona.mockRejectedValue(new Error(erro));
    for (const fn of [contarNaNewsletter, apagarDaNewsletter]) {
      await expect(chamar(fn, "leitora@exemplo.com")).rejects.toThrow(mensagem);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("erro do banco vira mensagem clara, e o e-mail não vai para o log", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "leitora@exemplo.com" },
    });
    await expect(chamar(apagarDaNewsletter, "leitora@exemplo.com")).rejects.toThrow(
      NEWSLETTER_FALHOU,
    );
    expect(JSON.stringify(m.log.mock.calls)).toContain("XX000");
    expect(JSON.stringify(m.log.mock.calls)).not.toContain("leitora");
  });

  it("resposta que não é número é falha, nunca sucesso", async () => {
    m.rpc.mockResolvedValue({ data: null, error: null });
    await expect(chamar(apagarDaNewsletter, "leitora@exemplo.com")).rejects.toThrow(
      NEWSLETTER_FALHOU,
    );
  });
});
