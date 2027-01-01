import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PWA: inscrição feita com a chave VAPID antiga precisa ser refeita. A linha
 * antiga sai do SERVIDOR primeiro; se isso falhar, nada muda aqui (a inscrição
 * local continua) e o botão recebe erro, em vez de deixar lixo no servidor.
 */
const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/infra/push.functions", () => ({
  pushConfigFn: () => mocks.config(),
  subscribePushFn: (a: unknown) => mocks.subscribe(a),
  unsubscribePushFn: (a: unknown) => mocks.unsubscribe(a),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: mocks.log } }));

const CHAVE_NOVA = Buffer.alloc(65, 7);
CHAVE_NOVA[0] = 4;
const CHAVE_VELHA = Buffer.alloc(65, 9);
CHAVE_VELHA[0] = 4;

function inscricao(chave: Buffer) {
  return {
    endpoint: "https://push.invalid/antigo",
    options: { applicationServerKey: new Uint8Array(chave).buffer },
    unsubscribe: vi.fn().mockResolvedValue(true),
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
  };
}

let atual: ReturnType<typeof inscricao> | null;
const novaInscricao = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  // trava entre abas simulada (Web Locks): a fila é estrita, como no navegador
  let cadeia: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_nome: string, ...args: unknown[]) => {
        const tarefa = args[args.length - 1] as () => Promise<unknown>;
        const vez = cadeia.then(() => tarefa());
        cadeia = vez.catch(() => undefined);
        return vez;
      },
    },
  });
  mocks.config.mockResolvedValue({ ativo: true, chavePublica: CHAVE_NOVA.toString("base64url") });
  atual = inscricao(CHAVE_VELHA);
  novaInscricao.mockResolvedValue({
    endpoint: "https://push.invalid/novo",
    getKey: () => new Uint8Array([4, 5, 6]).buffer,
  });
  vi.stubGlobal("Notification", {
    permission: "granted",
    requestPermission: async () => "granted",
  });
  vi.stubGlobal("PushManager", function PushManager() {});
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: async () => ({
        active: {},
        pushManager: { getSubscription: async () => atual, subscribe: novaInscricao },
      }),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("pedido de permissão e conferência com o servidor", () => {
  it("o pedido de permissão vem antes de qualquer espera de rede", async () => {
    const ordem: string[] = [];
    vi.stubGlobal("Notification", {
      permission: "default",
      requestPermission: async () => {
        ordem.push("permissao");
        return "denied";
      },
    });
    mocks.config.mockImplementation(async () => {
      ordem.push("config");
      return { ativo: true, chavePublica: CHAVE_NOVA.toString("base64url") };
    });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toEqual({ ok: false, error: "denied" });
    expect(ordem).toEqual(["permissao"]);
  });

  it("inscrição local com a chave atual é regravada no servidor uma vez por página", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
    expect(mocks.subscribe).toHaveBeenCalledOnce();
    expect(mocks.subscribe.mock.calls[0]?.[0]).toMatchObject({
      data: { endpoint: "https://push.invalid/antigo" },
    });
    expect(mocks.subscribe.mock.calls[0]?.[0]).not.toHaveProperty("data.shopId");
  });

  it("confirmação vence depois de 1 minuto: o servidor apagou a linha (410) e a tela volta a 'Ativar'", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      atual = inscricao(CHAVE_NOVA);
      mocks.subscribe.mockResolvedValueOnce({ ok: true });
      mocks.subscribe.mockResolvedValueOnce({ ok: false, error: "sem_inscricao" });
      const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
      await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
      await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
      expect(mocks.subscribe).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 61_000);
      await expect(inscricaoComChaveAtual("u1")).resolves.toBe(false);
      expect(mocks.subscribe).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("servidor recusa a regravação: não diz 'ativas' e tenta de novo na próxima", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.subscribe.mockResolvedValueOnce({ ok: false, error: "db" });
    mocks.subscribe.mockResolvedValueOnce({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(false);
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
    expect(mocks.subscribe).toHaveBeenCalledTimes(2);
  });
});

describe("conferência por usuário, rede instável e desativação", () => {
  it("outra pessoa entra no mesmo aparelho: regrava em nome dela", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("pessoa-a");
    await inscricaoComChaveAtual("pessoa-b");
    await inscricaoComChaveAtual("pessoa-b");
    expect(mocks.subscribe).toHaveBeenCalledTimes(2);
  });

  it("o navegador troca o endereço da inscrição: regrava a nova", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("u1");
    atual = { ...inscricao(CHAVE_NOVA), endpoint: "https://push.invalid/trocado" };
    await inscricaoComChaveAtual("u1");
    expect(mocks.subscribe).toHaveBeenCalledTimes(2);
    expect(mocks.subscribe.mock.calls[1]?.[0]).toMatchObject({
      data: { endpoint: "https://push.invalid/trocado" },
    });
  });

  it("servidor sem resposta na configuração: 'não sei' (o botão mantém o que mostrava)", async () => {
    mocks.config.mockRejectedValue(new Error("offline"));
    const { pushDisponivel } = await import("@/lib/infra/push-client");
    await expect(pushDisponivel()).resolves.toBeNull();
  });

  it("sem login não regrava nada no servidor", async () => {
    atual = inscricao(CHAVE_NOVA);
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual(null)).resolves.toBe(true);
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it("rede instável na conferência: 'não sei' (nem ativa nem desativada) e confere de novo depois", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.subscribe.mockRejectedValueOnce(new Error("offline"));
    mocks.subscribe.mockResolvedValueOnce({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBeNull();
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
  });

  it("desativar com o servidor fora do ar: desativa no aparelho e avisa que o servidor ficou pendente", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.unsubscribe.mockRejectedValue(new Error("offline"));
    const { disablePush } = await import("@/lib/infra/push-client");
    await expect(disablePush()).resolves.toEqual({ ok: true, pendenteNoServidor: true });
    expect(atual!.unsubscribe).toHaveBeenCalledOnce();
  });

  it("remoção pendente é tentada de novo na próxima conferência e some quando dá certo", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.unsubscribe.mockRejectedValueOnce(new Error("offline"));
    const { disablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await disablePush();
    expect(localStorage.getItem("brizu:push-remocao-pendente")).not.toBeNull();
    atual = null;
    mocks.unsubscribe.mockResolvedValueOnce({ ok: true, removidas: 1 });
    await inscricaoComChaveAtual("u1");
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
    expect(mocks.unsubscribe.mock.calls[1]?.[0]).toMatchObject({
      data: { endpoint: "https://push.invalid/antigo" },
    });
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });

  it("desativar: se o aparelho não desfaz, o servidor não é tocado e volta erro", async () => {
    atual = inscricao(CHAVE_NOVA);
    atual.unsubscribe.mockRejectedValue(new Error("falhou"));
    const { disablePush } = await import("@/lib/infra/push-client");
    await expect(disablePush()).resolves.toEqual({ ok: false });
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
  });
});

describe("logout que esgotou o prazo: desligar no aparelho", () => {
  it("desinscreve neste navegador e guarda a remoção do servidor para depois", async () => {
    atual = inscricao(CHAVE_NOVA);
    const { desligarNoAparelho } = await import("@/lib/infra/push-client");
    await expect(desligarNoAparelho()).resolves.toBe(true);
    expect(atual!.unsubscribe).toHaveBeenCalledOnce();
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toContain("push.invalid/antigo");
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
  });

  it("armazenamento bloqueado: desinscreve, mas NÃO confirma (sem pendência não há nova tentativa)", async () => {
    atual = inscricao(CHAVE_NOVA);
    const guardar = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      const { desligarNoAparelho } = await import("@/lib/infra/push-client");
      await expect(desligarNoAparelho()).resolves.toBe(false);
      expect(atual!.unsubscribe).toHaveBeenCalledOnce();
    } finally {
      guardar.mockRestore();
    }
  });

  it("desinscrição recusada: NÃO guarda a pendência (a conferência a trataria como reativação)", async () => {
    atual = inscricao(CHAVE_NOVA);
    atual.unsubscribe.mockResolvedValue(false);
    const { desligarNoAparelho } = await import("@/lib/infra/push-client");
    await expect(desligarNoAparelho()).resolves.toBe(false);
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });
});

describe("remoção pendente x reativação", () => {
  it("reativar com o MESMO endereço descarta a remoção pendente (não apaga a inscrição nova)", async () => {
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/novo", p256dh: "a", auth: "b" }),
    );
    atual = null;
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toMatchObject({ ok: true });
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
    expect(mocks.subscribe.mock.calls[0]?.[0]).not.toHaveProperty("data.shopId");
  });

  it("remoção pendente da MESMA inscrição (endereço e chaves) que o aparelho voltou a usar é descartada", async () => {
    atual = inscricao(CHAVE_NOVA);
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/antigo", p256dh: "AQID", auth: "AQID" }),
    );
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("u1");
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });

  it("remoção pendente em voo e Ativar ao mesmo tempo: a reativação só roda depois (fila)", async () => {
    atual = null;
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/novo", p256dh: "a", auth: "b" }),
    );
    let soltar: (v: unknown) => void = () => undefined;
    mocks.unsubscribe.mockImplementationOnce(() => new Promise((r) => (soltar = r)));
    mocks.subscribe.mockResolvedValue({ ok: true });
    const ordem: string[] = [];
    const { enablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    const conferencia = inscricaoComChaveAtual("u1");
    await new Promise((r) => setTimeout(r, 0));
    const ativacao = enablePush().then(() => ordem.push("ativou"));
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.subscribe).not.toHaveBeenCalled();
    ordem.push("removeu");
    soltar({ ok: true, removidas: 1 });
    await conferencia;
    await ativacao;
    expect(ordem).toEqual(["removeu", "ativou"]);
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });

  it("o pedido de permissão acontece no clique, antes de esperar a fila", async () => {
    atual = null;
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/x", p256dh: "a", auth: "b" }),
    );
    let soltar: (v: unknown) => void = () => undefined;
    mocks.unsubscribe.mockImplementationOnce(() => new Promise((r) => (soltar = r)));
    const pedido = vi.fn(async () => "granted");
    vi.stubGlobal("Notification", { permission: "default", requestPermission: pedido });
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { enablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    const conferencia = inscricaoComChaveAtual("u1");
    await new Promise((r) => setTimeout(r, 0));
    const ativacao = enablePush();
    await new Promise((r) => setTimeout(r, 0));
    // a fila está ocupada pela remoção, mas a permissão já foi pedida
    expect(pedido).toHaveBeenCalledOnce();
    soltar({ ok: true, removidas: 1 });
    await conferencia;
    await expect(ativacao).resolves.toMatchObject({ ok: true });
  });

  it("conferência em voo e Desativar ao mesmo tempo: a desativação só roda depois (fila)", async () => {
    atual = inscricao(CHAVE_NOVA);
    let soltar: (v: unknown) => void = () => undefined;
    mocks.subscribe.mockImplementationOnce(() => new Promise((r) => (soltar = r)));
    mocks.unsubscribe.mockResolvedValue({ ok: true, removidas: 1 });
    const ordem: string[] = [];
    const { disablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    const conferencia = inscricaoComChaveAtual("u1").then(() => ordem.push("conferiu"));
    await new Promise((r) => setTimeout(r, 0));
    const desativacao = disablePush().then(() => ordem.push("desativou"));
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    soltar({ ok: true });
    await conferencia;
    await desativacao;
    expect(ordem).toEqual(["conferiu", "desativou"]);
  });

  it("tarefa anterior presa por mais de 15 s: quem esperava desiste e NUNCA roda junto nem depois", async () => {
    vi.useFakeTimers();
    try {
      atual = inscricao(CHAVE_NOVA);
      let soltar: (v: unknown) => void = () => undefined;
      mocks.subscribe.mockImplementationOnce(() => new Promise((r) => (soltar = r)));
      mocks.unsubscribe.mockResolvedValue({ ok: true, removidas: 1 });
      const { disablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
      const conferencia = inscricaoComChaveAtual("u1");
      await vi.advanceTimersByTimeAsync(0);
      const desativacao = disablePush();
      await vi.advanceTimersByTimeAsync(15_001);
      await expect(desativacao).resolves.toEqual({ ok: false });
      soltar({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
      await conferencia;
      await vi.advanceTimersByTimeAsync(0);
      // a desativação que desistiu não rodou depois: nada foi desfeito
      expect(atual!.unsubscribe).not.toHaveBeenCalled();
      expect(mocks.unsubscribe).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sem trava entre abas (sem Web Locks): a remoção pendente não é concluída (outra aba poderia reativar)", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/x", p256dh: "a", auth: "b" }),
    );
    atual = null;
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("u1");
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem("brizu:push-remocao-pendente")).not.toBeNull();
  });

  it("desativar sem service worker registrado: nada a desfazer, é sucesso (logout não acusa falha)", async () => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: async () => undefined },
    });
    const { disablePush } = await import("@/lib/infra/push-client");
    await expect(disablePush()).resolves.toEqual({ ok: true });
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
  });

  it("desativar com o servidor respondendo 'não é sua': não guarda remoção pendente", async () => {
    atual = inscricao(CHAVE_NOVA);
    mocks.unsubscribe.mockResolvedValue({ ok: false, error: "forbidden" });
    const { disablePush } = await import("@/lib/infra/push-client");
    await expect(disablePush()).resolves.toEqual({ ok: true });
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });

  it("sem Web Locks: o clique em Ativar conclui a remoção pendente antes de criar a inscrição nova", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/velho", p256dh: "a", auth: "b" }),
    );
    atual = null;
    const ordem: string[] = [];
    mocks.unsubscribe.mockImplementation(async () => {
      ordem.push("remove-pendente");
      return { ok: true, removidas: 1 };
    });
    novaInscricao.mockImplementationOnce(async () => {
      ordem.push("cria-nova");
      return { endpoint: "https://push.invalid/novo", getKey: () => new Uint8Array([4]).buffer };
    });
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toMatchObject({ ok: true });
    expect(ordem).toEqual(["remove-pendente", "cria-nova"]);
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });

  it("falha ao registrar no servidor logo depois de criar a inscrição: desfaz a inscrição do navegador", async () => {
    atual = null;
    const criada = { ...inscricao(CHAVE_NOVA), endpoint: "https://push.invalid/novo" };
    novaInscricao.mockResolvedValueOnce(criada);
    mocks.subscribe.mockResolvedValueOnce({ ok: false, error: "falha_gravacao" });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toEqual({ ok: false, error: "server_error" });
    expect(criada.unsubscribe).toHaveBeenCalledOnce();
  });

  it("o navegador recusa criar a inscrição: subscribe_failed, sem erro no tratamento", async () => {
    atual = null;
    novaInscricao.mockRejectedValueOnce(new DOMException("recusado", "NotAllowedError"));
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toEqual({ ok: false, error: "subscribe_failed" });
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it("mesmo endereço com chaves DIFERENTES: a remoção pendente segue (é outra inscrição)", async () => {
    atual = inscricao(CHAVE_NOVA);
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/antigo", p256dh: "velha", auth: "velha" }),
    );
    mocks.unsubscribe.mockResolvedValue({ ok: true, removidas: 0 });
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("u1");
    expect(mocks.unsubscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { endpoint: "https://push.invalid/antigo", p256dh: "velha", auth: "velha" },
      }),
    );
  });

  it("servidor que nunca responde DENTRO da fila: a chamada é cancelada no prazo e a próxima operação roda", async () => {
    vi.useFakeTimers();
    try {
      atual = inscricao(CHAVE_NOVA);
      let sinal: AbortSignal | undefined;
      mocks.subscribe.mockImplementationOnce(
        (a: { signal?: AbortSignal }) =>
          new Promise((_resolver, recusar) => {
            sinal = a.signal;
            a.signal?.addEventListener("abort", () => recusar(new Error("cancelado")));
          }),
      );
      mocks.unsubscribe.mockResolvedValue({ ok: true, removidas: 1 });
      const { inscricaoComChaveAtual, disablePush } = await import("@/lib/infra/push-client");
      const conferencia = inscricaoComChaveAtual("u1");
      await vi.advanceTimersByTimeAsync(0);
      const desativacao = disablePush();
      await vi.advanceTimersByTimeAsync(10_001);
      expect(sinal?.aborted).toBe(true);
      // a conferência terminou ("não sei") e LIBEROU a fila: a desativação rodou
      await expect(conferencia).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      await expect(desativacao).resolves.toEqual({ ok: true });
      expect(atual!.unsubscribe).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("remoção pendente sem o segredo é descartada", async () => {
    localStorage.setItem(
      "brizu:push-remocao-pendente",
      JSON.stringify({ endpoint: "https://push.invalid/x", p256dh: "", auth: "" }),
    );
    atual = null;
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await inscricaoComChaveAtual("u1");
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem("brizu:push-remocao-pendente")).toBeNull();
  });
});

describe("navegador que não informa a chave da inscrição (iOS)", () => {
  function semChave() {
    const s = inscricao(CHAVE_NOVA);
    (s.options as { applicationServerKey: ArrayBuffer | null }).applicationServerKey = null;
    return s;
  }

  it("sem chave guardada na ativação: conta como antiga (não diz 'ativas')", async () => {
    atual = semChave();
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(false);
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it("chave guardada de OUTRA chave (troca de VAPID): refaz no clique", async () => {
    localStorage.setItem("brizu:push-chave-da-inscricao", CHAVE_VELHA.toString("base64url"));
    atual = semChave();
    mocks.unsubscribe.mockResolvedValue({ ok: true });
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { enablePush, inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(false);
    await expect(enablePush()).resolves.toMatchObject({ ok: true });
    expect(atual!.unsubscribe).toHaveBeenCalledOnce();
    expect(novaInscricao).toHaveBeenCalledOnce();
    expect(localStorage.getItem("brizu:push-chave-da-inscricao")).toBe(
      CHAVE_NOVA.toString("base64url"),
    );
  });

  it("chave guardada igual à atual: ativa", async () => {
    localStorage.setItem("brizu:push-chave-da-inscricao", CHAVE_NOVA.toString("base64url"));
    atual = semChave();
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { inscricaoComChaveAtual } = await import("@/lib/infra/push-client");
    await expect(inscricaoComChaveAtual("u1")).resolves.toBe(true);
  });
});

describe("enablePush com inscrição da chave antiga", () => {
  it("servidor recusa remover a antiga: devolve erro e não mexe na inscrição local", async () => {
    mocks.unsubscribe.mockResolvedValue({ ok: false, error: "db" });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toEqual({ ok: false, error: "server_error" });
    expect(atual!.unsubscribe).not.toHaveBeenCalled();
    expect(novaInscricao).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it("falha de rede ao remover a antiga: mesmo comportamento", async () => {
    mocks.unsubscribe.mockRejectedValue(new Error("offline"));
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toEqual({ ok: false, error: "server_error" });
    expect(atual!.unsubscribe).not.toHaveBeenCalled();
  });

  it("servidor remove a antiga: desfaz a local e refaz com a chave nova", async () => {
    mocks.unsubscribe.mockResolvedValue({ ok: true });
    mocks.subscribe.mockResolvedValue({ ok: true });
    const { enablePush } = await import("@/lib/infra/push-client");
    await expect(enablePush()).resolves.toMatchObject({ ok: true });
    // remoção leva o segredo da inscrição (prova de que é ESTE aparelho)
    expect(mocks.unsubscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { endpoint: "https://push.invalid/antigo", p256dh: "AQID", auth: "AQID" },
      }),
    );
    expect(atual!.unsubscribe).toHaveBeenCalledOnce();
    expect(novaInscricao).toHaveBeenCalledOnce();
  });
});
