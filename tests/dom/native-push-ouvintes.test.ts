import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * App nativo: cada tentativa de registro remove os próprios ouvintes. Uma
 * tentativa que esgotou o tempo não pode capturar o token de uma tentativa
 * nova (de outra pessoa) e enviá-lo com a sessão e a loja antigas.
 */
const mocks = vi.hoisted(() => ({
  ouvintes: new Map<string, Set<(dado: { value: string }) => void>>(),
  registrar: vi.fn(),
}));

vi.mock("@/lib/conta/secure-storage", () => ({ platform: async () => "android" }));
vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: {
    checkPermissions: async () => ({ receive: "granted" }),
    requestPermissions: async () => ({ receive: "granted" }),
    register: () => mocks.registrar(),
    addListener: (evento: string, fn: (dado: { value: string }) => void) => {
      const lista = mocks.ouvintes.get(evento) ?? new Set();
      lista.add(fn);
      mocks.ouvintes.set(evento, lista);
      return Promise.resolve({ remove: async () => void lista.delete(fn) });
    },
  },
}));

function emitirRegistro(token: string) {
  for (const fn of mocks.ouvintes.get("registration") ?? []) fn({ value: token });
}

describe("registro de push nativo: ouvintes por tentativa", () => {
  const envios: Array<{ token: string; autorizacao: string | null }> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    mocks.ouvintes.clear();
    mocks.registrar.mockReset();
    envios.length = 0;
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const corpo = JSON.parse(String(init.body)) as { token: string };
        const cabecalhos = new Headers(init.headers);
        envios.push({ token: corpo.token, autorizacao: cabecalhos.get("Authorization") });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("tentativa que esgotou o tempo não envia o token da tentativa seguinte (outra sessão)", async () => {
    const { registrarPushNativo, marcarPushNativoComoNaoRegistrado } =
      await import("@/lib/mobile/native-push");
    const primeira = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(15_001);
    await expect(primeira).resolves.toEqual({ ok: false, motivo: "sem_token" });

    marcarPushNativoComoNaoRegistrado();
    const segunda = registrarPushNativo("loja-b", "sessao-b", "pessoa-sessao-b");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-novo");
    await expect(segunda).resolves.toEqual({ ok: true, token: "token-novo" });

    expect(envios).toEqual([{ token: "token-novo", autorizacao: "Bearer sessao-b" }]);
    // nenhum ouvinte sobrando depois das duas tentativas
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.ouvintes.get("registration")?.size ?? 0).toBe(0);
    expect(mocks.ouvintes.get("registrationError")?.size ?? 0).toBe(0);
  });

  it("duas tentativas ao mesmo tempo: cada uma recebe o próprio token e envia com a própria sessão", async () => {
    mocks.registrar.mockImplementation(() => undefined);
    const { registrarPushNativo } = await import("@/lib/mobile/native-push");
    const a = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    const b = registrarPushNativo("loja-b", "sessao-b", "pessoa-sessao-b");
    await vi.advanceTimersByTimeAsync(0);
    // só a primeira está registrando agora (a segunda espera a vez)
    expect(mocks.registrar).toHaveBeenCalledTimes(1);
    emitirRegistro("token-a");
    await expect(a).resolves.toEqual({ ok: true, token: "token-a" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.registrar).toHaveBeenCalledTimes(2);
    emitirRegistro("token-b");
    await expect(b).resolves.toEqual({ ok: true, token: "token-b" });
    expect(envios).toEqual([
      { token: "token-a", autorizacao: "Bearer sessao-a" },
      { token: "token-b", autorizacao: "Bearer sessao-b" },
    ]);
  });

  it("outra pessoa na mesma loja sem passar pelo logout: registra de novo e a anterior deixa de contar", async () => {
    const { registrarPushNativo, pushNativoRegistrado } = await import("@/lib/mobile/native-push");
    const ana = registrarPushNativo("loja-a", "sessao-ana", "ana");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-tablet");
    await expect(ana).resolves.toEqual({ ok: true, token: "token-tablet" });
    expect(pushNativoRegistrado("loja-a", "ana")).toBe(true);
    // a sessão virou a da Bia sem "Sair": o botão não pode mostrar ativo para ela
    expect(pushNativoRegistrado("loja-a", "bia")).toBe(false);
    const bia = registrarPushNativo("loja-a", "sessao-bia", "bia");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-tablet");
    await expect(bia).resolves.toEqual({ ok: true, token: "token-tablet" });
    expect(pushNativoRegistrado("loja-a", "bia")).toBe(true);
    expect(pushNativoRegistrado("loja-a", "ana")).toBe(false);
    expect(envios.map((e) => e.autorizacao)).toEqual(["Bearer sessao-ana", "Bearer sessao-bia"]);
  });

  it("registrado na loja A não bloqueia registrar na loja B (mesma pessoa)", async () => {
    const { registrarPushNativo, pushNativoRegistrado } = await import("@/lib/mobile/native-push");
    const a = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await a;
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-a")).toBe(true);
    expect(pushNativoRegistrado("loja-b", "pessoa-sessao-a")).toBe(false);
    const b = registrarPushNativo("loja-b", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await expect(b).resolves.toEqual({ ok: true, token: "token-x" });
    expect(pushNativoRegistrado("loja-b", "pessoa-sessao-a")).toBe(true);
    // voltar para a loja A: continua registrada (A→B→A não oferece de novo)
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-a")).toBe(true);
    await expect(registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a")).resolves.toEqual({
      ok: false,
      motivo: "sem_token",
    });
    expect(envios).toHaveLength(2);
  });

  it("logout durante a tentativa: o token que chega depois não é enviado com a sessão que saiu", async () => {
    const { registrarPushNativo, marcarPushNativoComoNaoRegistrado, pushNativoRegistrado } =
      await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-que-saiu", "pessoa-sessao-que-saiu");
    await vi.advanceTimersByTimeAsync(0);
    marcarPushNativoComoNaoRegistrado();
    emitirRegistro("token-tardio");
    await expect(tentativa).resolves.toEqual({ ok: false, motivo: "sem_token" });
    expect(envios).toEqual([]);
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-que-saiu")).toBe(false);
  });

  it("logout durante o ENVIO do token: o envio é cancelado e a loja não fica marcada", async () => {
    let sinalDoEnvio: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolver, recusar) => {
            sinalDoEnvio = init.signal ?? undefined;
            init.signal?.addEventListener("abort", () =>
              recusar(new DOMException("cancelado", "AbortError")),
            );
          }),
      ),
    );
    const { registrarPushNativo, marcarPushNativoComoNaoRegistrado, pushNativoRegistrado } =
      await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-que-saiu", "pessoa-sessao-que-saiu");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await vi.advanceTimersByTimeAsync(0);
    expect(sinalDoEnvio?.aborted).toBe(false);
    marcarPushNativoComoNaoRegistrado();
    expect(sinalDoEnvio?.aborted).toBe(true);
    await expect(tentativa).resolves.toEqual({ ok: false, motivo: "sem_token" });
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-que-saiu")).toBe(false);
  });

  it("gravação confirmada DEPOIS do logout (que já desativou o token): o token é desativado de novo", async () => {
    const chamadas: string[] = [];
    let confirmarPost: ((r: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        chamadas.push(String(init.method));
        if (init.method === "POST") {
          return new Promise<Response>((resolver) => {
            confirmarPost = resolver;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }),
    );
    const { registrarPushNativo, desativarTokensNoServidor } =
      await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-tardio");
    await vi.advanceTimersByTimeAsync(0);
    expect(chamadas).toEqual(["POST"]);
    // logout: a espera pela fila esgota com o POST ainda em voo
    const logout = desativarTokensNoServidor("sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(20_001);
    await expect(logout).resolves.toBe(false);
    expect(chamadas).toEqual(["POST", "DELETE"]);
    // o servidor confirma a gravação só agora (reativou o token): desfaz de novo
    confirmarPost?.(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(tentativa).resolves.toEqual({ ok: false, motivo: "sem_token" });
    expect(chamadas).toEqual(["POST", "DELETE", "DELETE"]);
  });

  it("logout sem rede: a desativação fica GUARDADA e só a sessão da DONA a conclui", async () => {
    let redeFora = false;
    const deletes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === "DELETE") {
          deletes.push(new Headers(init.headers).get("Authorization") ?? "");
          if (redeFora) throw new TypeError("sem rede");
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const mod = await import("@/lib/mobile/native-push");
    const tentativa = mod.registrarPushNativo("loja-a", "sessao-ana", "ana");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-guardado");
    await expect(tentativa).resolves.toEqual({ ok: true, token: "token-guardado" });
    redeFora = true;
    await expect(mod.desativarTokensNoServidor("sessao-ana", "ana")).resolves.toBe(false);
    // sobrevive à memória do processo: está no armazenamento do aparelho, com a dona
    const guardado = () => JSON.parse(localStorage.getItem("brizu:push-nativo-tokens") ?? "[]");
    expect(guardado()).toEqual([{ token: "token-guardado", usuarioId: "ana", pendente: true }]);
    // o app foi fechado e reaberto; a Bia entra com rede: a pendência é da Ana,
    // e a sessão da Bia não desativa linhas da Ana. A pendência FICA
    vi.resetModules();
    redeFora = false;
    const reaberto = await import("@/lib/mobile/native-push");
    const antesDaBia = deletes.length;
    await reaberto.concluirRemocoesNativasPendentes("sessao-bia", "bia");
    expect(deletes.length).toBe(antesDaBia);
    expect(guardado()).toEqual([{ token: "token-guardado", usuarioId: "ana", pendente: true }]);
    // a Ana volta: a sessão dela conclui a própria pendência
    await reaberto.concluirRemocoesNativasPendentes("sessao-ana", "ana");
    expect(deletes.at(-1)).toBe("Bearer sessao-ana");
    expect(guardado()).toEqual([]);
    // concluído: o próximo "Sair" dela não o reenvia
    const antesDoLogout = deletes.length;
    await expect(reaberto.desativarTokensNoServidor("sessao-ana", "ana")).resolves.toBe(true);
    expect(deletes.length).toBe(antesDoLogout);
  });

  it("remoção que chega depois do Sair volta 401 (R18): fica pendente e a próxima sessão conclui", async () => {
    localStorage.setItem(
      "brizu:push-nativo-tokens",
      JSON.stringify([{ token: "token-x", usuarioId: "ana", pendente: true }]),
    );
    const autorizacoes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const quem = new Headers(init.headers).get("Authorization") ?? "";
        autorizacoes.push(quem);
        const encerrada = quem === "Bearer sessao-encerrada";
        return new Response("{}", { status: encerrada ? 401 : 200 });
      }),
    );
    const mod = await import("@/lib/mobile/native-push");
    const guardado = () => JSON.parse(localStorage.getItem("brizu:push-nativo-tokens") ?? "[]");
    await mod.concluirRemocoesNativasPendentes("sessao-encerrada", "ana");
    expect(guardado()).toEqual([{ token: "token-x", usuarioId: "ana", pendente: true }]);
    await mod.concluirRemocoesNativasPendentes("sessao-nova", "ana");
    expect(guardado()).toEqual([]);
    expect(autorizacoes).toEqual(["Bearer sessao-encerrada", "Bearer sessao-nova"]);
  });

  it("a mesma pessoa registra de novo o token pendente: deixa de estar pendente (não apaga o novo)", async () => {
    localStorage.setItem(
      "brizu:push-nativo-tokens",
      JSON.stringify([{ token: "token-x", usuarioId: "bia", pendente: true }]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) =>
        init.method === "DELETE"
          ? Promise.reject(new TypeError("sem rede"))
          : new Response(JSON.stringify({ ok: true }), { status: 200 }),
      ),
    );
    const { registrarPushNativo } = await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-bia", "bia");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await expect(tentativa).resolves.toEqual({ ok: true, token: "token-x" });
    expect(JSON.parse(localStorage.getItem("brizu:push-nativo-tokens") ?? "[]")).toEqual([
      { token: "token-x", usuarioId: "bia" },
    ]);
  });

  it("confirmação tardia da pessoa A não desativa o registro da pessoa B: B só envia depois do DELETE de A", async () => {
    const chamadas: string[] = [];
    let confirmarPostDeA: ((r: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const quem = new Headers(init.headers).get("Authorization");
        chamadas.push(`${init.method} ${quem}`);
        if (init.method === "POST" && quem === "Bearer sessao-ana") {
          return new Promise<Response>((resolver) => {
            confirmarPostDeA = resolver;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }),
    );
    const { registrarPushNativo, desativarTokensNoServidor, pushNativoRegistrado } =
      await import("@/lib/mobile/native-push");
    const deA = registrarPushNativo("loja-a", "sessao-ana", "ana");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-tablet");
    await vi.advanceTimersByTimeAsync(0);
    const logout = desativarTokensNoServidor("sessao-ana", "ana");
    await vi.advanceTimersByTimeAsync(20_001);
    await logout;
    // B entra e ativa enquanto o POST de A ainda está em voo
    const deB = registrarPushNativo("loja-a", "sessao-bia", "bia");
    await vi.advanceTimersByTimeAsync(0);
    expect(chamadas.some((c) => c.endsWith("sessao-bia"))).toBe(false);
    confirmarPostDeA?.(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(deA).resolves.toEqual({ ok: false, motivo: "sem_token" });
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-tablet");
    await expect(deB).resolves.toEqual({ ok: true, token: "token-tablet" });
    // a ordem prova que nenhum DELETE de A cai depois da gravação de B
    expect(chamadas).toEqual([
      "POST Bearer sessao-ana",
      "DELETE Bearer sessao-ana",
      "DELETE Bearer sessao-ana",
      "POST Bearer sessao-bia",
    ]);
    expect(pushNativoRegistrado("loja-a", "bia")).toBe(true);
  });

  it("app fechado e reaberto: o logout ainda desativa o token gravado na execução anterior", async () => {
    const deletes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === "DELETE") deletes.push(String(init.body));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const antes = await import("@/lib/mobile/native-push");
    const tentativa = antes.registrarPushNativo("loja-a", "sessao-ana", "ana");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-de-ontem");
    await expect(tentativa).resolves.toEqual({ ok: true, token: "token-de-ontem" });
    // o app foi fechado: a memória do processo some
    vi.resetModules();
    const depois = await import("@/lib/mobile/native-push");
    await expect(depois.desativarTokensNoServidor("sessao-ana", "ana")).resolves.toBe(true);
    expect(deletes).toEqual([JSON.stringify({ token: "token-de-ontem" })]);
  });

  it("pedido que esperava na fila durante o logout não envia nada quando chega a vez", async () => {
    const { registrarPushNativo, marcarPushNativoComoNaoRegistrado } =
      await import("@/lib/mobile/native-push");
    const primeira = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    const naFila = registrarPushNativo("loja-b", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    marcarPushNativoComoNaoRegistrado();
    emitirRegistro("token-a");
    await primeira;
    await vi.advanceTimersByTimeAsync(0);
    await expect(naFila).resolves.toEqual({ ok: false, motivo: "sem_token" });
    expect(envios).toEqual([]);
  });

  it("servidor que não responde ao envio do token: cancelado depois do prazo, sem marcar a loja", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolver, recusar) => {
            init.signal?.addEventListener("abort", () =>
              recusar(new DOMException("cancelado", "AbortError")),
            );
          }),
      ),
    );
    const { registrarPushNativo, pushNativoRegistrado } = await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await vi.advanceTimersByTimeAsync(15_001);
    await expect(tentativa).resolves.toEqual({ ok: false, motivo: "falha_no_servidor" });
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-a")).toBe(false);
  });

  it("200 sem a confirmação {ok:true} (gravação falhou): não conta como registrado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 200 })),
    );
    const { registrarPushNativo, pushNativoRegistrado } = await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-x");
    await expect(tentativa).resolves.toEqual({ ok: false, motivo: "falha_no_servidor" });
    expect(pushNativoRegistrado("loja-a", "pessoa-sessao-a")).toBe(false);
  });

  it("logout: desativa no servidor os tokens gravados nesta execução", async () => {
    const { registrarPushNativo, desativarTokensNoServidor } =
      await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-do-aparelho");
    await tentativa;
    const remocoes: Array<{ metodo?: string; corpo: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        remocoes.push({ metodo: init.method, corpo: String(init.body) });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    await expect(desativarTokensNoServidor("sessao-a", "pessoa-sessao-a")).resolves.toBe(true);
    expect(remocoes).toEqual([
      { metodo: "DELETE", corpo: JSON.stringify({ token: "token-do-aparelho" }) },
    ]);
    // já desativado: não tenta de novo
    await expect(desativarTokensNoServidor("sessao-a", "pessoa-sessao-a")).resolves.toBe(true);
    expect(remocoes).toHaveLength(1);
  });

  it("logout no meio do envio do token: espera o envio e desativa o token que o servidor gravou", async () => {
    let concluirEnvio: (r: Response) => void = () => undefined;
    const chamadas: Array<{ metodo?: string; corpo: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        chamadas.push({ metodo: init.method, corpo: String(init.body) });
        if (init.method === "DELETE") {
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return new Promise<Response>((resolver) => (concluirEnvio = resolver));
      }),
    );
    const { registrarPushNativo, desativarTokensNoServidor } =
      await import("@/lib/mobile/native-push");
    const tentativa = registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-gravado-no-meio");
    await vi.advanceTimersByTimeAsync(0);
    // o logout começa com o POST ainda em voo
    const logout = desativarTokensNoServidor("sessao-a", "pessoa-sessao-a");
    // o servidor confirma a gravação DEPOIS que o logout começou
    concluirEnvio(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tentativa;
    await expect(logout).resolves.toBe(true);
    expect(chamadas.filter((c) => c.metodo === "DELETE")).toEqual([
      { metodo: "DELETE", corpo: JSON.stringify({ token: "token-gravado-no-meio" }) },
    ]);
  });

  it("registro que não termina dentro da espera do logout: logout NÃO confirmado, token conhecido desativado", async () => {
    const chamadas: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        chamadas.push(String(init.method));
        if (init.method === "DELETE") {
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return new Promise<Response>(() => undefined); // o POST nunca responde
      }),
    );
    const { registrarPushNativo, desativarTokensNoServidor } =
      await import("@/lib/mobile/native-push");
    void registrarPushNativo("loja-a", "sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(0);
    emitirRegistro("token-incerto");
    await vi.advanceTimersByTimeAsync(0);
    const logout = desativarTokensNoServidor("sessao-a", "pessoa-sessao-a");
    await vi.advanceTimersByTimeAsync(20_001);
    await expect(logout).resolves.toBe(false);
    // o token cuja gravação ficou incerta foi desativado mesmo assim
    expect(chamadas).toContain("DELETE");
  });
});
