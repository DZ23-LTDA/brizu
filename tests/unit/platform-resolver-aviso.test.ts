/**
 * R64-C (A): platform_notifications deixa de aceitar escrita pelo navegador (migração 20261124003360), então "resolver aviso"
 * grava pelo SERVIDOR, só depois de conferir o super admin com segundo fator. Antes gravava com o cliente da sessão, e
 * qualquer membro da loja conseguia alterar qualquer coluna dos avisos dela pela API.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  admin: null as unknown,
  recusar: false,
  logErro: vi.fn(),
}));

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
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (estado.recusar) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: (...a: unknown[]) => estado.logErro(...a), info: vi.fn(), warn: vi.fn() },
}));

const { platformResolveNotification } = await import("@/lib/plataforma/platform-centers.functions");

const AVISO = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const OUTRO = "1c9b7080-2d3e-4f60-9b8c-1d2e3f405162";
const sessao = () => {
  const usada = vi.fn();
  return { usada, supabase: { from: usada } };
};
const chamar = (contexto: unknown) =>
  (platformResolveNotification as unknown as (a: unknown) => Promise<unknown>)({
    data: { id: AVISO },
    context: contexto,
  });

let sb: ReturnType<typeof makeSupabaseMock>;
beforeEach(() => {
  estado.recusar = false;
  estado.logErro.mockReset();
  sb = makeSupabaseMock(
    {
      platform_notifications: [
        { id: AVISO, resolved_at: null, read_at: null, message: "m" },
        // aviso de outra loja: o servidor grava sem a proteção por linha, então o filtro por id é o único freio
        { id: OUTRO, resolved_at: null, read_at: null, message: "outro" },
      ],
    },
    { gravar: true },
  );
  estado.admin = sb;
});

describe("platformResolveNotification grava pelo servidor", () => {
  it("super admin: marca lido e resolvido pelo cliente do servidor, sem tocar na sessão nem no texto", async () => {
    const s = sessao();
    await expect(chamar({ userId: "admin-1", supabase: s.supabase })).resolves.toEqual({
      ok: true,
    });
    expect(s.usada).not.toHaveBeenCalled();
    const linhas = sb.tabelas.platform_notifications as Array<Record<string, unknown>>;
    expect(linhas.find((l) => l.id === AVISO)!.resolved_at).not.toBeNull();
    expect(linhas.find((l) => l.id === OUTRO)).toMatchObject({ resolved_at: null, read_at: null });
    const gravacao = sb.chamadas.find((c) => c.operacao === "update")!;
    expect(gravacao.tabela).toBe("platform_notifications");
    expect(Object.keys(gravacao.dados as object).sort()).toEqual(["read_at", "resolved_at"]);
  });

  it("quem não é super admin é recusado e nada é gravado", async () => {
    estado.recusar = true;
    await expect(chamar({ userId: "dona-1", supabase: sessao().supabase })).rejects.toThrow(
      "Forbidden",
    );
    expect(sb.chamadas).toEqual([]);
  });

  it("id que não existe: responde que o aviso não existe mais, e nada é alterado", async () => {
    sb = makeSupabaseMock(
      { platform_notifications: [{ id: OUTRO, resolved_at: null, read_at: null }] },
      { gravar: true },
    );
    estado.admin = sb;
    await expect(chamar({ userId: "admin-1", supabase: sessao().supabase })).rejects.toThrow(
      "Este aviso não existe mais.",
    );
    expect((sb.tabelas.platform_notifications as Array<Record<string, unknown>>)[0]).toMatchObject({
      resolved_at: null,
    });
  });

  it("falha do banco: mensagem fixa ao navegador e o detalhe só no log", async () => {
    sb = makeSupabaseMock(
      { platform_notifications: [] },
      { erros: { "platform_notifications.update": { message: "detalhe interno" } } },
    );
    estado.admin = sb;
    await expect(chamar({ userId: "admin-1", supabase: sessao().supabase })).rejects.toThrow(
      "Não foi possível resolver o aviso agora.",
    );
    expect(estado.logErro).toHaveBeenCalled();
  });
});
