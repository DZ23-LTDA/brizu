import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nonceDoPedido } from "@/lib/infra/nonce-do-pedido";
import { logger } from "@/lib/infra/logger";

/**
 * O servidor inteiro (src/server.ts) com o SSR trocado por um dublê: o código da CSP que a
 * página lê é o do próprio pedido, e a página de erro também sai protegida (R64, A10).
 */
const ssr = vi.hoisted(() => ({ fetch: vi.fn<(r: Request) => Promise<Response>>() }));
vi.mock("@tanstack/react-start/server-entry", () => ({ default: ssr }));

type Servidor = { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> };
let servidor: Servidor;
beforeAll(async () => {
  servidor = (await import("@/server")).default;
}, 60_000);
beforeEach(() => {
  ssr.fetch.mockReset();
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
});

const pedir = (caminho: string) =>
  servidor.fetch(new Request(`https://brizu.com.br${caminho}`), {}, {});
const scripts = (r: Response) =>
  /script-src ([^;]*)/.exec(r.headers.get("content-security-policy") ?? "")![1]!;
const pagina = (corpo: string) =>
  new Response(corpo, { headers: { "content-type": "text/html; charset=utf-8" } });

describe("código da CSP por pedido", () => {
  it("dois pedidos ao mesmo tempo: cada página lê o seu código, igual ao do cabeçalho", async () => {
    let soltar = () => {};
    const juntos = new Promise<void>((r) => (soltar = r));
    let dentro = 0;
    ssr.fetch.mockImplementation(async () => {
      if (++dentro === 2) soltar();
      await juntos;
      return pagina(nonceDoPedido() ?? "sem código");
    });
    const respostas = await Promise.all([pedir("/a"), pedir("/b")]);
    const codigos = await Promise.all(respostas.map((r) => r.text()));
    expect(codigos[0]).not.toBe(codigos[1]);
    respostas.forEach((r, i) => {
      expect(codigos[i]).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(scripts(r)).toContain(`'nonce-${codigos[i]}'`);
      expect(r.headers.get("cache-control")).toBe("private, no-cache");
    });
    expect(nonceDoPedido()).toBeUndefined();
  });

  it.each([
    ["o SSR estoura", () => Promise.reject(new Error("queda"))],
    [
      "o h3 engole o erro",
      () =>
        Promise.resolve(Response.json({ unhandled: true, message: "HTTPError" }, { status: 500 })),
    ],
  ])("página de erro (%s): sem cache compartilhado e sem script embutido", async (_, falha) => {
    ssr.fetch.mockImplementation(falha);
    const r = await pedir("/");
    expect(r.status).toBe(500);
    expect(r.headers.get("cache-control")).toBe("private, no-cache");
    expect(scripts(r)).not.toContain("'unsafe-inline'");
    expect(await r.text()).not.toMatch(/<script/i);
  });
});
