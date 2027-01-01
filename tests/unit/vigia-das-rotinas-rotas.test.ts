/**
 * Rota que responde 200 com trabalho perdido não conta como fim bom (20261124003660): senão a vigia nunca avisa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const enviarAvisosDeExclusao = vi.hoisted(() => vi.fn());
const enviarAvisosDaVigia = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));
vi.mock("@/lib/plataforma/avisos-de-exclusao.server", () => ({ enviarAvisosDeExclusao }));
vi.mock("@/lib/plataforma/vigia-das-rotinas.server", () => ({ enviarAvisosDaVigia }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "1.1.1.1",
  tooManyRequests: () => new Response("", { status: 429 }),
}));

const comprovantes = vi.hoisted(() => vi.fn());
vi.mock("@/lib/financeiro/cobranca-cliente.server", () => ({
  stripeDeProducaoBloqueada: () => false,
}));
vi.mock("@/lib/financeiro/cobranca-cliente-varredura.server", () => ({
  varrerCobrancasDoCliente: async () => ({ pendencias: 0 }),
  clienteStripeDaCobranca: () => ({}),
}));
vi.mock("@/lib/financeiro/comprovante-por-email.server", () => ({
  enviarComprovantesPendentes: comprovantes,
}));
vi.mock("@/lib/plataforma/comunicado-por-email.server", () => ({
  enviarComunicadosPendentes: async () => ({}),
}));
vi.mock("@/lib/atendimento/convite-de-retorno.server", () => ({
  enviarConvitesDeRetorno: async () => ({}),
}));

import { Route as varredura } from "@/routes/api/public/hooks/cobranca-cliente-varredura";
import { Route as exclusao } from "@/routes/api/public/hooks/avisos-de-exclusao";
import { Route as vigia } from "@/routes/api/public/hooks/vigia-das-rotinas";

const SEGREDO = "s".repeat(40);
type Rota = { options: unknown };
const postar = (rota: Rota, segredo = SEGREDO) =>
  (
    rota.options as {
      server: { handlers: { POST: (c: { request: Request }) => Promise<Response> } };
    }
  ).server.handlers.POST({
    request: new Request("http://localhost/hook", {
      method: "POST",
      headers: { "x-cron-secret": segredo },
    }),
  });

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SEGREDO);
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
  enviarAvisosDeExclusao.mockReset();
  enviarAvisosDaVigia.mockReset().mockResolvedValue({ rotinas: 0, enviados: 0 });
});

describe("rotas vigiadas", () => {
  it.each([
    [{ enviado: 2, recusado: 0, falhou: 0, sem_envio: 0 }, true],
    [{ enviado: 2, recusado: 0, falhou: 1, sem_envio: 0 }, true],
    [{ enviado: 0, recusado: 0, falhou: 1, sem_envio: 0 }, false],
    [{ enviado: 0, recusado: 0, falhou: 0, sem_envio: 1 }, false],
  ])("avisos de exclusão %o registra o fim: %s", async (resumo, registra) => {
    enviarAvisosDeExclusao.mockResolvedValue(resumo);
    expect((await postar(exclusao)).status).toBe(200);
    expect(rpc.mock.calls.length > 0).toBe(registra);
  });

  it("a varredura só registra o fim quando os envios que vão junto também rodaram", async () => {
    comprovantes.mockResolvedValueOnce({});
    await postar(varredura);
    expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockClear();
    comprovantes.mockRejectedValueOnce(new Error("x"));
    expect((await postar(varredura)).status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a rota do e-mail da vigia exige o segredo", async () => {
    expect((await postar(vigia, "errado")).status).toBe(401);
    expect(enviarAvisosDaVigia).not.toHaveBeenCalled();
  });

  it("a rota do e-mail da vigia registra o próprio fim", async () => {
    expect((await postar(vigia)).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("brizu_rotina_ok", {
      _nome: "brizu-vigia-aviso",
      _falhas: 0,
    });
  });

  it("e-mail que não saiu vira 503 e não registra o fim", async () => {
    enviarAvisosDaVigia.mockRejectedValue(new Error("x"));
    expect((await postar(vigia)).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });
});
