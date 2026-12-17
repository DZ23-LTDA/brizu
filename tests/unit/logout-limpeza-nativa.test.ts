import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * O logout que as telas usam também limpa o app nativo: invalida o registro de
 * push, apaga os segredos do aparelho e desfaz o registro no plugin. Nenhuma
 * falha dessas etapas é escondida: o logout volta como não confirmado.
 */
const mocks = vi.hoisted(() => ({
  plataforma: "web" as string,
  ordem: [] as string[],
  falharSegredos: false,
  falharPlugin: false,
  pushWeb: false,
  falharPushWeb: false,
  travarPushWeb: false,
  falharTokensServidor: false,
  falharOuvintes: false,
  pendenteNoServidor: false,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: "sessao", user: { id: "pessoa" } } },
      }),
    },
  },
}));
vi.mock("@/lib/infra/push-client", () => ({
  isPushSupported: () => mocks.pushWeb,
  disablePush: async () => {
    mocks.ordem.push("push-web");
    if (mocks.travarPushWeb) return new Promise(() => undefined);
    return mocks.pendenteNoServidor
      ? { ok: true, pendenteNoServidor: true }
      : { ok: !mocks.falharPushWeb };
  },
  desligarNoAparelho: async () => {
    mocks.ordem.push("desligado-no-aparelho");
    return true;
  },
}));
vi.mock("@/lib/mobile/native-push", () => ({
  marcarPushNativoComoNaoRegistrado: () => void mocks.ordem.push("push-invalidado"),
  desativarTokensNoServidor: async () => {
    mocks.ordem.push("tokens-servidor");
    return !mocks.falharTokensServidor;
  },
}));
vi.mock("@/lib/conta/secure-storage", () => ({
  platform: async () => mocks.plataforma,
  clearSecrets: async () => {
    mocks.ordem.push("segredos");
    if (mocks.falharSegredos) throw new Error("keychain");
  },
}));
vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: {
    removeAllListeners: async () => {
      mocks.ordem.push("ouvintes");
      if (mocks.falharOuvintes) throw new Error("ouvintes");
    },
    unregister: async () => {
      mocks.ordem.push("unregister");
      if (mocks.falharPlugin) throw new Error("plugin");
    },
  },
}));

const { logoutWithLocalCleanup } = await import("@/lib/conta/logout");

const sair = (erroRemoto: unknown = null) =>
  logoutWithLocalCleanup({
    signOut: async () => ({ error: erroRemoto }),
    clearLocalState: () => void mocks.ordem.push("local"),
  });

describe("logout com limpeza do app nativo", () => {
  beforeEach(() => {
    mocks.plataforma = "web";
    mocks.ordem.length = 0;
    mocks.falharSegredos = false;
    mocks.falharPlugin = false;
    mocks.pushWeb = false;
    mocks.falharPushWeb = false;
    mocks.travarPushWeb = false;
    mocks.falharTokensServidor = false;
    mocks.falharOuvintes = false;
    mocks.pendenteNoServidor = false;
  });

  it("navegador: desativado no aparelho mas com remoção PENDENTE no servidor: logout não confirmado", async () => {
    mocks.pushWeb = true;
    mocks.pendenteNoServidor = true;
    await expect(sair()).resolves.toEqual({ ok: false });
    expect(mocks.ordem).not.toContain("desligado-no-aparelho");
  });

  it("app nativo: falha ao remover os ouvintes NÃO impede o unregister no provedor", async () => {
    mocks.plataforma = "android";
    mocks.falharOuvintes = true;
    await expect(sair()).resolves.toEqual({ ok: false });
    expect(mocks.ordem).toContain("unregister");
  });

  it("app nativo: desativa os tokens no SERVIDOR antes de sair da conta", async () => {
    mocks.plataforma = "android";
    const antesDeSair: string[] = [];
    const resultado = await logoutWithLocalCleanup({
      signOut: async () => {
        antesDeSair.push(...mocks.ordem);
        return { error: null };
      },
      clearLocalState: () => undefined,
    });
    expect(resultado).toEqual({ ok: true });
    expect(antesDeSair).toContain("tokens-servidor");
  });

  it("falha ao desativar os tokens no servidor: logout não confirmado, mas sai", async () => {
    mocks.plataforma = "android";
    mocks.falharTokensServidor = true;
    const sair = vi.fn(async () => ({ error: null }));
    await expect(
      logoutWithLocalCleanup({ signOut: sair, clearLocalState: () => undefined }),
    ).resolves.toEqual({ ok: false });
    expect(sair).toHaveBeenCalledOnce();
  });

  it("desativação do push travada (servidor lento): o logout segue depois do prazo", async () => {
    vi.useFakeTimers();
    try {
      mocks.pushWeb = true;
      mocks.travarPushWeb = true;
      const antesDeSair: string[] = [];
      const sair = vi.fn(async () => {
        antesDeSair.push(...mocks.ordem);
        return { error: null };
      });
      const resultado = logoutWithLocalCleanup({ signOut: sair, clearLocalState: () => undefined });
      await vi.advanceTimersByTimeAsync(5_001);
      await expect(resultado).resolves.toEqual({ ok: false });
      expect(sair).toHaveBeenCalledOnce();
      // prazo esgotado: a inscrição é desligada NESTE aparelho antes de sair
      expect(antesDeSair).toContain("desligado-no-aparelho");
    } finally {
      vi.useRealTimers();
    }
  });

  it("navegador com notificações: desativa ANTES de sair da conta (computador compartilhado)", async () => {
    mocks.pushWeb = true;
    const ordem: string[] = [];
    const resultado = await logoutWithLocalCleanup({
      signOut: async () => {
        ordem.push(...mocks.ordem, "saiu");
        return { error: null };
      },
      clearLocalState: () => undefined,
    });
    expect(resultado).toEqual({ ok: true });
    expect(ordem).toEqual(["push-web", "saiu"]);
  });

  it("falha ao desativar as notificações do navegador: logout não confirmado, mas sai mesmo assim", async () => {
    mocks.pushWeb = true;
    mocks.falharPushWeb = true;
    const sair = vi.fn(async () => ({ error: null }));
    const resultado = await logoutWithLocalCleanup({
      signOut: sair,
      clearLocalState: () => undefined,
    });
    expect(resultado).toEqual({ ok: false });
    expect(sair).toHaveBeenCalledOnce();
  });

  it("na web: limpa o estado local e invalida o push, sem tocar no aparelho", async () => {
    await expect(sair()).resolves.toEqual({ ok: true });
    expect(mocks.ordem).toEqual(["local", "push-invalidado"]);
  });

  it("no app nativo: invalida o push, apaga os segredos e desfaz o registro no plugin", async () => {
    mocks.plataforma = "android";
    await expect(sair()).resolves.toEqual({ ok: true });
    expect(mocks.ordem).toEqual([
      "tokens-servidor",
      "local",
      "push-invalidado",
      "segredos",
      "ouvintes",
      "unregister",
    ]);
  });

  it("logout remoto falhando: a limpeza do aparelho acontece mesmo assim", async () => {
    mocks.plataforma = "ios";
    await expect(sair(new Error("offline"))).resolves.toEqual({ ok: false });
    expect(mocks.ordem).toContain("segredos");
    expect(mocks.ordem).toContain("unregister");
  });

  it("falha ao apagar os segredos do aparelho: logout não confirmado, e o plugin ainda é limpo", async () => {
    mocks.plataforma = "android";
    mocks.falharSegredos = true;
    await expect(sair()).resolves.toEqual({ ok: false });
    expect(mocks.ordem).toContain("unregister");
  });

  it("falha ao desfazer o registro no plugin: logout não confirmado", async () => {
    mocks.plataforma = "android";
    mocks.falharPlugin = true;
    await expect(sair()).resolves.toEqual({ ok: false });
  });
});
