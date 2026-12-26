import { beforeEach, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// R64: o banco devolve o erro da auditoria em vez de lançar; ele não pode passar despercebido.
const m = vi.hoisted(() => ({ falha: false, erro: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock(
      { platform_audit_log: [] },
      {
        gravar: true,
        erros: m.falha ? { "platform_audit_log.insert": { message: "sem espaço" } } : {},
      },
    );
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: () => undefined }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: m.erro } }));

const { logPlatformAudit } = await import("@/lib/plataforma/platform-audit.server");

beforeEach(() => m.erro.mockClear());

it.each([
  [true, 1],
  [false, 0],
])(
  "falha ao gravar = %s: registra o erro %i vez(es) e não derruba a operação",
  async (falha, n) => {
    m.falha = falha;
    // quem chama fica sabendo se a auditoria foi gravada (003333)
    await expect(logPlatformAudit({ action: "shop.suspend", actor_id: null })).resolves.toBe(
      !falha,
    );
    expect(m.erro).toHaveBeenCalledTimes(n);
  },
);
