/**
 * A rota de uma rotina só registra "terminou bem" (public.brizu_rotina_ok) quando terminou mesmo: resposta 2xx,
 * sem ok: false no corpo e sem falha que a própria rota aponte. O registro nunca muda a resposta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

import { logger } from "@/lib/infra/logger";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const chamar = (resposta: () => Response, rotina: Parameters<typeof vigiada>[0] = "brizu-blog") =>
  vigiada(rotina, async () => resposta())({ request: new Request("http://localhost/hook") });

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: true, error: null });
});

describe("rotina vigiada", () => {
  it("registra a resposta 200 com ok, e devolve o corpo ainda legível", async () => {
    const r = await chamar(() => Response.json({ ok: true, n: 2 }));
    expect(rpc).toHaveBeenCalledWith("brizu_rotina_ok", { _nome: "brizu-blog", _falhas: 0 });
    expect(await r.json()).toEqual({ ok: true, n: 2 });
  });

  it("terminou com falha parcial: registra o fim e leva a contagem", async () => {
    const rotina = { nome: "brizu-blog", falhas: (c: Record<string, unknown>) => Number(c.ruins) };
    await chamar(() => Response.json({ ok: true, ruins: 3 }), rotina);
    expect(rpc).toHaveBeenCalledWith("brizu_rotina_ok", { _nome: "brizu-blog", _falhas: 3 });
    // contador que a rota não trouxe não vira NaN no banco
    await chamar(() => Response.json({ ok: true }), rotina);
    expect(rpc).toHaveBeenLastCalledWith("brizu_rotina_ok", { _nome: "brizu-blog", _falhas: 0 });
  });

  it.each([
    ["ok: false com 200", () => Response.json({ ok: false })],
    ["503", () => Response.json({ ok: true }, { status: 503 })],
    ["401 em texto", () => new Response("Unauthorized", { status: 401 })],
    ["200 que não é JSON", () => new Response("<html>erro</html>")],
  ])("não registra %s", async (_nome, resposta) => {
    await chamar(resposta);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("não registra quando a rota aponta falha por dentro", async () => {
    const rotina = {
      nome: "brizu-blog",
      falhou: (corpo: Record<string, unknown>) => !!corpo.falhas,
    };
    await chamar(() => Response.json({ ok: true, falhas: 1 }), rotina);
    expect(rpc).not.toHaveBeenCalled();
    await chamar(() => Response.json({ ok: true, falhas: 0 }), rotina);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["o banco recusa", () => rpc.mockResolvedValue({ data: null, error: { message: "x" } })],
    ["a chamada estoura", () => rpc.mockRejectedValue(new Error("rede"))],
  ])("devolve a resposta mesmo quando %s", async (_nome, preparar) => {
    preparar();
    expect((await chamar(() => Response.json({ ok: true }))).status).toBe(200);
  });

  it("avisa no registro do servidor quando o banco não conhece a rotina", async () => {
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: false, error: null });
    await chamar(() => Response.json({ ok: true }));
    expect(aviso).toHaveBeenCalledWith("[vigia] fim não registrado", {
      rotina: "brizu-blog",
      erro: "rotina fora da lista",
    });
    aviso.mockRestore();
  });
});
