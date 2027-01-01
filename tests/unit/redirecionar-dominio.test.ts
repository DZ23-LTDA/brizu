import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, lista, espera } = vi.hoisted(() => ({
  rpc: vi.fn(),
  lista: vi.fn(),
  espera: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args?: unknown) => {
      const resposta = (
        nome === "brizu_dominios_conhecidos" ? lista() : rpc(nome, args)
      ) as Promise<unknown>;
      return {
        abortSignal: (sinal: AbortSignal) => {
          espera(nome, sinal);
          return resposta;
        },
      };
    },
  },
}));

const conhecidos = { data: ["salaodaana.com.br"], error: null };

// o módulo guarda a lista de domínios: cada teste começa com ele novo
let redirecionarDominio: (r: Request) => Promise<Response | null>;

const pedir = (url: string, init?: RequestInit) => redirecionarDominio(new Request(url, init));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.resetModules();
  rpc.mockResolvedValue({ data: "salao-da-ana", error: null });
  lista.mockResolvedValue(conhecidos);
  ({ redirecionarDominio } = await import("@/lib/loja/redirecionar-dominio.server"));
});

describe("domínio próprio leva à página da loja", () => {
  it.each([
    ["/", "https://brizu.com.br/salao-da-ana"],
    ["/agendar", "https://brizu.com.br/agendar/salao-da-ana"],
    ["/agendar/", "https://brizu.com.br/agendar/salao-da-ana"],
    ["/qualquer/outra/coisa", "https://brizu.com.br/salao-da-ana"],
    ["//evil.com/x", "https://brizu.com.br/salao-da-ana"],
  ])("%s vai para %s", async (caminho, destino) => {
    const r = await pedir(`https://salaodaana.com.br${caminho}`);
    expect(r?.status).toBe(302);
    expect(r?.headers.get("location")).toBe(destino);
    expect(r?.headers.get("cache-control")).toBe("private, max-age=60");
    expect(rpc).toHaveBeenCalledWith("brizu_dominio_resolver", {
      _dominio: "salaodaana.com.br",
    });
  });

  it("só utm_* segue: código, token e destino forjado ficam para trás", async () => {
    const r = await pedir(
      "https://salaodaana.com.br/?utm_source=cartao&code=abc&token=x&redirect=https://evil.com&utm_evil=1&utm_campaign=verao",
    );
    expect(r?.headers.get("location")).toBe(
      "https://brizu.com.br/salao-da-ana?utm_source=cartao&utm_campaign=verao",
    );
  });

  it("www. é o mesmo domínio", async () => {
    await pedir("https://www.salaodaana.com.br/");
    expect(rpc).toHaveBeenCalledWith("brizu_dominio_resolver", {
      _dominio: "salaodaana.com.br",
    });
  });

  it("o destino nunca sai do X-Forwarded-Host, nem ele escolhe a loja", async () => {
    const forjado = { headers: { "x-forwarded-host": "salaodaana.com.br" } };
    expect(await pedir("https://brizu.com.br/", forjado)).toBeNull();
    expect(await pedir("http://brizu-app:3000/", forjado)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    const r = await pedir("https://salaodaana.com.br/", {
      headers: { "x-forwarded-host": "evil.com" },
    });
    expect(r?.headers.get("location")).toBe("https://brizu.com.br/salao-da-ana");
  });

  it.each([
    "https://brizu.com.br/",
    "https://www.brizu.com.br/",
    "https://adm.dz23.com.br/",
    "http://localhost:3000/",
    "http://127.0.0.1/",
    "http://203.0.113.9/",
    "http://[2001:db8::1]/",
    "http://brizu-app:3000/",
  ])("%s não é domínio de loja: nem consulta o banco", async (url) => {
    expect(await pedir(url)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("só leitura é redirecionada", async () => {
    expect(await pedir("https://salaodaana.com.br/", { method: "POST" })).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("nome que ninguém provou segue como qualquer endereço, sem consultar a loja", async () => {
    for (let i = 0; i < 40; i++) expect(await pedir(`https://inventado${i}.com/`)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(lista).toHaveBeenCalledTimes(1);
  });

  it("inventar nomes não atrapalha quem abre o domínio de uma loja", async () => {
    for (let i = 0; i < 40; i++) await pedir(`https://inventado${i}.com/`);
    expect((await pedir("https://salaodaana.com.br/"))?.status).toBe(302);
  });

  it("pedidos juntos leem a lista uma vez só", async () => {
    await Promise.all([pedir("https://a.com/"), pedir("https://b.com/")]);
    expect(lista).toHaveBeenCalledTimes(1);
  });

  it("domínio recém-verificado passa a responder em até um minuto", async () => {
    vi.useFakeTimers();
    lista.mockResolvedValueOnce({ data: [], error: null });
    expect(await pedir("https://salaodaana.com.br/")).toBeNull();
    vi.advanceTimersByTime(61_000);
    expect((await pedir("https://salaodaana.com.br/"))?.status).toBe(302);
    expect(lista).toHaveBeenCalledTimes(2);
  });

  it("lista que não relê continua valendo, sem insistir a cada pedido", async () => {
    vi.useFakeTimers();
    await pedir("https://salaodaana.com.br/");
    lista.mockResolvedValue({ data: null, error: { code: "XX000" } });
    vi.advanceTimersByTime(61_000);
    expect((await pedir("https://salaodaana.com.br/"))?.status).toBe(302);
    await pedir("https://outro.com/");
    expect(lista).toHaveBeenCalledTimes(2);
  });

  it("sem lista nenhuma a resposta é genérica, e a tentativa espera um pouco", async () => {
    vi.useFakeTimers();
    lista.mockRejectedValue(new Error("fora"));
    for (let i = 0; i < 3; i++) expect((await pedir("https://outro.com/"))?.status).toBe(503);
    expect(lista).toHaveBeenCalledTimes(1);
    lista.mockResolvedValue(conhecidos);
    vi.advanceTimersByTime(11_000);
    expect((await pedir("https://salaodaana.com.br/"))?.status).toBe(302);
  });

  it("domínio removido depois da leitura segue como qualquer endereço", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await pedir("https://salaodaana.com.br/")).toBeNull();
  });

  it("conferido e hoje inativo responde genérico, sem dizer nada da loja", async () => {
    rpc.mockResolvedValue({ data: "", error: null });
    const r = await pedir("https://salaodaana.com.br/agendar");
    expect(r?.status).toBe(404);
    expect(r?.headers.get("location")).toBeNull();
    expect(await r?.text()).toBe("Endereço não disponível.");
  });

  it("falha do banco não inventa destino: resposta genérica", async () => {
    for (const falha of [
      () => rpc.mockResolvedValue({ data: null, error: { code: "XX000" } }),
      () => rpc.mockRejectedValue(new Error("fora")),
    ]) {
      falha();
      const r = await pedir("https://salaodaana.com.br/");
      expect(r?.status).toBe(503);
      expect(r?.headers.get("location")).toBeNull();
      expect(r?.headers.get("cache-control")).toBe("no-store");
      expect(await r?.text()).toBe("Endereço não disponível.");
    }
    rpc.mockResolvedValue({ data: "salao-da-ana", error: null });
    expect((await pedir("https://salaodaana.com.br/"))?.status).toBe(302);
  });

  it("as duas consultas ao banco levam prazo", async () => {
    await pedir("https://salaodaana.com.br/");
    for (const nome of ["brizu_dominios_conhecidos", "brizu_dominio_resolver"])
      expect(espera).toHaveBeenCalledWith(nome, expect.any(AbortSignal));
  });
});
