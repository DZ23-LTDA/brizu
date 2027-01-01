/**
 * A entrada do suporte (item 1.165): o servidor consome o link, registra a sessão e só então a entrega. Se o
 * registro não fechar, a sessão que nasceu é encerrada e nada volta para a tela.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  passos: [] as string[],
  recusa: null as { message: string } | null,
  ligar: null as { message: string } | null,
  verificar: null as { message: string } | null,
  registra: true,
  recuperando: null as string | null,
  email: true,
  textoDoEmail: "",
}));

const token = `x.${btoa(JSON.stringify({ session_id: "sessao-nova" }))}.y`;
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      verifyOtp: async (p: { token_hash: string }) => {
        m.passos.push(`consumir:${p.token_hash}`);
        return m.verificar
          ? { data: { session: null }, error: m.verificar }
          : { data: { session: { access_token: token, refresh_token: "r" } }, error: null };
      },
      signOut: async (o: { scope: string }) => {
        m.passos.push(`sair:${o.scope}`);
        return { error: null };
      },
    },
  }),
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: { text: string }) => {
    m.textoDoEmail = e.text;
    return { ok: m.email };
  },
}));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: null, navegador: null }),
}));

const admin = {
  rpc: async (nome: string, args: Record<string, unknown>) => {
    m.passos.push(nome);
    if (nome === "brizu_suporte_preparar")
      return m.recusa
        ? { data: null, error: m.recusa }
        : { data: { id: "s-1", email: "pessoa@exemplo.invalid" }, error: null };
    if (nome === "brizu_suporte_ligar") {
      expect(args).toEqual({ _id: "s-1", _sessao: "sessao-nova" });
      return m.ligar
        ? { data: null, error: m.ligar }
        : { data: "2026-12-26T12:30:00Z", error: null };
    }
    if (nome === "brizu_sessao_em_recuperacao") return { data: m.recuperando, error: null };
    if (nome === "brizu_registrar_link_do_servidor")
      return { data: m.registra, error: m.registra ? null : { code: "57014" } };
    return { data: true, error: null };
  },
  auth: {
    admin: {
      generateLink: async () => ({
        data: {
          user: { id: "pessoa" },
          properties: { hashed_token: "h", action_link: "https://link.invalid" },
        },
        error: null,
      }),
    },
  },
};

const abrir = async () => {
  vi.stubEnv("SUPABASE_URL", "https://banco.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_teste");
  const { abrirSuporte } = await import("@/lib/plataforma/suporte-na-conta.server");
  return abrirSuporte(admin as never, {
    ator: "equipe",
    atorSessao: "sessao-da-equipe",
    usuario: "pessoa",
    loja: "loja",
    motivo: "horário não salva",
  });
};

beforeEach(() => {
  Object.assign(m, {
    passos: [],
    recusa: null,
    ligar: null,
    verificar: null,
    registra: true,
    recuperando: null,
    email: true,
  });
});

describe("entrar na conta como suporte", () => {
  it("registra antes, consome o link no servidor e nunca devolve o link", async () => {
    const r = await abrir();
    expect(m.passos).toEqual([
      "brizu_suporte_preparar",
      "brizu_sessao_em_recuperacao",
      "brizu_registrar_link_do_servidor",
      "consumir:h",
      "brizu_suporte_ligar",
    ]);
    expect(r).toEqual({
      id: "s-1",
      access_token: token,
      refresh_token: "r",
      vale_ate: "2026-12-26T12:30:00Z",
      avisada: true,
    });
    expect(JSON.stringify(r)).not.toContain("link.invalid");
  });

  it("a pessoa está recuperando a senha: não entra, fecha o registro e diz quando tentar (3577)", async () => {
    m.recuperando = "sessao-dela";
    await expect(abrir()).rejects.toThrow("Tente de novo em 30 minutos");
    expect(m.passos).toEqual([
      "brizu_suporte_preparar",
      "brizu_sessao_em_recuperacao",
      "sair:local",
      "brizu_suporte_encerrar",
    ]);
  });

  it("ATAQUE: recusada pelo banco, nenhuma sessão nasce", async () => {
    m.recusa = { message: "suporte_conta_da_plataforma" };
    await expect(abrir()).rejects.toThrow("equipe do Brizu não podem");
    expect(m.passos).toEqual(["brizu_suporte_preparar"]);
  });

  it("recusa desconhecida não mostra o texto do banco", async () => {
    m.recusa = { message: "relation private.x does not exist" };
    await expect(abrir()).rejects.toThrow("Nenhum acesso ficou aberto");
  });

  it.each([
    ["a sessão não foi registrada", { ligar: { message: "suporte_nao_ligou" } }],
    ["o link não valeu", { verificar: { message: "expired" } }],
  ])(
    "ATAQUE: %s: a sessão que nasceu sai, o registro fecha e nada é entregue",
    async (_n, falha) => {
      Object.assign(m, falha);
      await expect(abrir()).rejects.toThrow("Nenhum acesso ficou aberto");
      expect(m.passos.slice(-2)).toEqual(["sair:local", "brizu_suporte_encerrar"]);
    },
  );

  it("ATAQUE: o link sem registro contaria como e-mail provado: não é usado, e nada abre", async () => {
    m.registra = false;
    await expect(abrir()).rejects.toThrow("Nenhum acesso ficou aberto");
    expect(m.passos.some((p) => p.startsWith("consumir:"))).toBe(false);
  });

  it("o aviso diz o motivo, o prazo, onde encerrar e que um link pedido antes pode ter caído", async () => {
    await abrir();
    expect(m.textoDoEmail).toContain("horário não salva");
    expect(m.textoDoEmail).toContain("30 minutos");
    expect(m.textoDoEmail).toContain("/conta/suporte");
    expect(m.textoDoEmail).toContain("É só pedir outro");
    m.email = false;
    await expect(abrir()).resolves.toMatchObject({ avisada: false });
  });
});
