/**
 * Parada e lembrete ao mesmo tempo (3469). O provedor daqui recusa como o Resend: mais de 10 pedidos num segundo, somando tudo,
 * dá 429. O envio é o de verdade; só a rede e o banco são falsos.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  fila: [] as Array<{ tipo: string }>,
  vagaAte: 0,
  vez: 0,
  bancoLento: 0,
  pedidos: [] as Array<{ quem: string; em: number; status: number }>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      // como no banco: uma vaga por janela, contada para todos os servidores
      if (nome === "rate_limit_check") {
        const agora = Date.now();
        if (agora <= estado.vagaAte) {
          const falta = Math.round((estado.vagaAte - agora) / 1000);
          return { data: [{ allowed: false, retry_after: falta }], error: null };
        }
        estado.vagaAte = agora + Number(args._window_seconds) * 1000;
        return { data: [{ allowed: true, retry_after: args._window_seconds }], error: null };
      }
      if (nome === "brizu_comunicados_a_enviar") {
        return { data: estado.fila.splice(0, Number(args._limite)), error: null };
      }
      // o banco responde de seis em seis: sem espaço na saída, seis pedidos chegariam juntos ao provedor
      if (args._resultado === "tentando") {
        const atraso = estado.bancoLento + (5 - (estado.vez++ % 6)) * 200;
        await new Promise((pronto) => setTimeout(pronto, atraso));
      }
      return { data: true, error: null };
    },
  },
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  ehProducao: () => false,
  lerAmbiente: (n: string) =>
    n === "EMAIL_FROM"
      ? "Brizu <avisos@brizu.example.com>"
      : n === "RESEND_API_KEY"
        ? "chave-de-teste"
        : undefined,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { enviarComunicadosPendentes } = await import("@/lib/plataforma/comunicado-por-email.server");
const { sendEmail } = await import("@/lib/email/send.server");
const { PARADAS_POR_MINUTO, EMAILS_POR_MINUTO } =
  await import("@/lib/plataforma/comunicado-formulario");

const RESPOSTA_MS = 300;
const itens = (quantos: number, tipo: string) =>
  Array.from({ length: quantos }, (_, i) => ({
    id: `${tipo}-${i}`,
    tipo,
    titulo: "Aviso",
    texto: "Texto",
    comeca_em: "2026-12-29T01:00:00Z",
    termina_em: "2026-12-29T02:30:00Z",
    mensagem: null,
    destino: `dona${i}@exemplo.com`,
    fusos: ["America/Sao_Paulo"],
  }));
const de = (quem: string) => estado.pedidos.filter((p) => p.quem === quem);
/** O segundo mais cheio, em qualquer ponto do tempo. */
const pico = (pedidos: Array<{ em: number }>) =>
  Math.max(...pedidos.map((p) => pedidos.filter((q) => q.em > p.em - 1000 && q.em <= p.em).length));

beforeEach(() => {
  vi.useFakeTimers();
  estado.fila = [];
  estado.vagaAte = 0;
  estado.vez = 0;
  estado.bancoLento = 0;
  estado.pedidos = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const em = Date.now();
    const quem = (JSON.parse(init.body) as { tags: Array<{ value: string }> }).tags[0]!.value;
    const status = estado.pedidos.filter((p) => p.em > em - 1000).length >= 10 ? 429 : 200;
    estado.pedidos.push({ quem, em, status });
    await new Promise((pronto) => setTimeout(pronto, RESPOSTA_MS));
    return new Response(JSON.stringify({ id: "recibo" }), { status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ritmo do comunicado", () => {
  it("lembrete no meio de uma parada grande sai na hora, mesmo com duas rodadas juntas", async () => {
    estado.fila = itens(1_000, "parada");
    const rodadas = [enviarComunicadosPendentes(), enviarComunicadosPendentes()];
    const demoras: number[] = [];
    const lembretes = Array.from({ length: 100 }, async (_, i) => {
      await new Promise((pronto) => setTimeout(pronto, i * 400));
      const comeco = Date.now();
      const r = await sendEmail({
        to: "cliente@exemplo.com",
        subject: "Seu horário",
        text: "Amanhã às 10:00",
        tags: [{ name: "tipo", value: "lembrete" }],
      });
      demoras.push(Date.now() - comeco);
      return r.ok;
    });
    await vi.runAllTimersAsync();
    expect(await Promise.all(lembretes)).toEqual(Array(100).fill(true));
    expect(Math.max(...demoras)).toBe(RESPOSTA_MS);
    await Promise.all(rodadas);
    expect(de("comunicado").length).toBeGreaterThan(30);
    expect(pico(de("comunicado"))).toBeLessThanOrEqual(5);
    expect(estado.pedidos.filter((p) => p.status === 429)).toEqual([]);
  });

  it("um minuto de parada entrega o que a previsão da tela promete, e a rodada acaba antes da próxima", async () => {
    estado.fila = itens(1_000, "parada");
    const comeco = Date.now();
    const rodada = enviarComunicadosPendentes();
    await vi.runAllTimersAsync();
    expect((await rodada).enviados).toBeGreaterThanOrEqual(PARADAS_POR_MINUTO);
    expect(Math.max(...de("comunicado").map((p) => p.em)) - comeco).toBeLessThan(60_000);
  });

  it("servidor travado não junta os pedidos que esperavam a vez", async () => {
    estado.fila = itens(30, "parada");
    const rodada = enviarComunicadosPendentes();
    await vi.advanceTimersByTimeAsync(2_000);
    // o relógio anda 3 segundos sem nenhum temporizador rodar
    vi.setSystemTime(Date.now() + 3_000);
    await vi.runAllTimersAsync();
    await rodada;
    expect(de("comunicado").length).toBeGreaterThan(10);
    expect(pico(de("comunicado"))).toBeLessThanOrEqual(5);
  });

  it("dois servidores com o banco lento não somam os ritmos; o que não coube fica para depois", async () => {
    vi.resetModules();
    const outro = await import("@/lib/plataforma/comunicado-por-email.server");
    estado.fila = itens(300, "parada");
    estado.bancoLento = 4_000;
    const rodadas = Promise.all([enviarComunicadosPendentes(), outro.enviarComunicadosPendentes()]);
    await vi.runAllTimersAsync();
    const [a, b] = await rodadas;
    expect(a.enviados).toBeGreaterThan(0);
    expect(b.enviados).toBeGreaterThan(0);
    expect(a.depois + b.depois).toBeGreaterThan(0);
    expect(pico(de("comunicado"))).toBeLessThanOrEqual(5);
  });

  it("só a parada acelera: manutenção fica em 30 por rodada", async () => {
    estado.fila = [...itens(10, "parada"), ...itens(200, "manutencao")];
    const rodada = enviarComunicadosPendentes();
    await vi.runAllTimersAsync();
    expect((await rodada).enviados).toBe(EMAILS_POR_MINUTO);
  });
});
