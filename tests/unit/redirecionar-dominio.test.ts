import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

import { redirecionarDominio } from "@/lib/loja/redirecionar-dominio.server";

const pedir = (url: string, init?: RequestInit) => redirecionarDominio(new Request(url, init));

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: "salao-da-ana", error: null });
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

  it("desconhecido ou pendente segue como qualquer endereço", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await pedir("https://outro.com/")).toBeNull();
  });

  it("conferido e hoje inativo responde genérico, sem dizer nada da loja", async () => {
    rpc.mockResolvedValue({ data: "", error: null });
    const r = await pedir("https://salaodaana.com.br/agendar");
    expect(r?.status).toBe(404);
    expect(r?.headers.get("location")).toBeNull();
    expect(await r?.text()).toBe("Endereço não disponível.");
  });

  it("falha do banco não inventa destino", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    expect(await pedir("https://salaodaana.com.br/")).toBeNull();
    rpc.mockRejectedValue(new Error("fora"));
    expect(await pedir("https://salaodaana.com.br/")).toBeNull();
  });
});
