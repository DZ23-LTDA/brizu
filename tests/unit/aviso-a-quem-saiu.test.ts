/** R64: o e-mail a quem deixou de ser a dona (Auth e provedor simulados). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ email: "ana@exemplo.com", ler: vi.fn(), enviar: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { auth: { admin: { getUserById: m.ler } } },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.enviar }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn() } }));
const { avisarQuemSaiu } = await import("@/lib/financeiro/billing/aviso-a-quem-saiu.server");

beforeEach(() => {
  m.email = "ana@exemplo.com";
  m.ler.mockReset().mockImplementation(async () => ({ data: { user: { email: m.email } } }));
  m.enviar.mockReset().mockResolvedValue({ ok: true });
});

describe("aviso a quem deixou de ser a dona", () => {
  it("diz qual estabelecimento, que não haverá cobrança e onde ficam as faturas", async () => {
    await avisarQuemSaiu("ana", "Studio Ana");
    const { to, text } = m.enviar.mock.calls[0]![0];
    expect(to).toBe("ana@exemplo.com");
    expect(text).toContain("Studio Ana passou para outra pessoa");
    expect(text).toContain("não haverá novas cobranças");
    expect(text).toContain("/app/perfil");
  });

  it("ataque: o nome do estabelecimento não vira código no e-mail", async () => {
    await avisarQuemSaiu("ana", "<img src=x onerror=alert(1)>");
    expect(m.enviar.mock.calls[0]![0].html).not.toContain("<img src=x");
  });

  it("conta só de telefone não recebe e-mail", async () => {
    m.email = "wa_5511999990000@dz23.local";
    await avisarQuemSaiu("ana", "Studio Ana");
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("provedor ou Auth fora do ar não derruba o encerramento", async () => {
    m.enviar.mockRejectedValue(new Error("fora"));
    await expect(avisarQuemSaiu("ana", null)).resolves.toBeUndefined();
    m.ler.mockRejectedValue(new Error("fora"));
    await expect(avisarQuemSaiu("ana", null)).resolves.toBeUndefined();
  });
});
