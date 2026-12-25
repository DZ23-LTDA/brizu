import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 4. Em produção, e-mail só sai com o remetente do domínio próprio: sem EMAIL_FROM o envio era
 * feito como onboarding@resend.dev.
 */
const erro = vi.hoisted(() => vi.fn());
vi.mock("@/lib/infra/logger", () => ({ logger: { error: erro } }));
const { sendEmail } = await import("@/lib/email/send.server");

const enviar = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"id":"e1"}'));
const remetente = () => JSON.parse(String(enviar.mock.calls[0]![1].body)).from as string;
const mandar = (from?: string) =>
  sendEmail({ to: "ana@exemplo.test", subject: "Oi", text: "Oi", from });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", enviar);
  vi.stubEnv("RESEND_API_KEY", "chave-de-teste");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("EMAIL_FROM", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("remetente do e-mail", () => {
  it.each([
    ["ausente", ""],
    ["de teste do Resend", "Brizu <onboarding@resend.dev>"],
    ["de teste, em maiúsculas", "Onboarding@RESEND.DEV"],
  ])("produção com EMAIL_FROM %s: recusa, não chama o Resend e registra", async (_n, valor) => {
    vi.stubEnv("EMAIL_FROM", valor);
    expect(await mandar()).toEqual({
      ok: false,
      error: "EMAIL_FROM não configurado",
      semEnvio: true,
    });
    expect(enviar).not.toHaveBeenCalled();
    expect(erro).toHaveBeenCalledTimes(1);
    // sem o endereço de ninguém no log
    expect(JSON.stringify(erro.mock.calls)).not.toContain("@");
  });

  it("produção com o domínio próprio: envia", async () => {
    vi.stubEnv("EMAIL_FROM", "Brizu <oi@brizu.example>");
    expect(await mandar()).toEqual({ ok: true, id: "e1" });
    expect(remetente()).toBe("Brizu <oi@brizu.example>");
  });

  it("o nome do estabelecimento vai no remetente, com o endereço do Brizu", async () => {
    vi.stubEnv("EMAIL_FROM", "Brizu <oi@brizu.example>");
    expect((await mandar("Salão da Ana via Brizu <oi@brizu.example>")).ok).toBe(true);
    expect(remetente()).toBe("Salão da Ana via Brizu <oi@brizu.example>");
  });

  it.each([
    "Brizu <oi@outro.example>",
    "oi@brizu.example <oi@outro.example>",
    "Brizu <oi@brizu.example.outro.example>",
    "sem endereço",
    "Ana <x@outro.example> via Brizu <oi@brizu.example>",
    "Ana, x@outro.example, Brizu <oi@brizu.example>",
    "Ana\r\nBcc: x <oi@brizu.example>",
  ])("ATAQUE: remetente de outro domínio ou com endereço a mais (%s) não sai", async (de) => {
    vi.stubEnv("EMAIL_FROM", "Brizu <oi@brizu.example>");
    expect((await mandar(de)).ok).toBe(false);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("fora de produção: o endereço de teste continua valendo", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect((await mandar()).ok).toBe(true);
    expect(remetente()).toBe("Brizu <onboarding@resend.dev>");
  });
});
