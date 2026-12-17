/**
 * Base do webhook da Evolution (EVOLUTION_WEBHOOK_BASE_URL):
 * - sem a variável, o webhook usa a origem do site (como antes);
 * - com ela, usa a base dada (a Evolution em outro contêiner não alcança
 *   "localhost" do app: no PC, http://host.docker.internal:3100);
 * - valor inválido é recusado (falha fechado) sem repetir o valor no erro.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/atendimento/evolution-status-fence.server", () => ({
  applyEvolutionStatusSnapshot: vi.fn(),
  captureEvolutionStatusSnapshot: vi.fn(),
}));

import { baseDoWebhookEvolution, buildWebhookUrl } from "@/lib/atendimento/evolution.server";

function ambiente(base: string | undefined) {
  vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example");
  vi.stubEnv("SITE_ORIGIN", "");
  vi.stubEnv("PUBLIC_APP_URL", "");
  vi.stubEnv("PUBLIC_APP_HOST", "");
  vi.stubEnv("EVOLUTION_WEBHOOK_BASE_URL", base ?? "");
}

describe("base do webhook da Evolution", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sem a variável: origem do site, como antes", () => {
    ambiente(undefined);
    expect(baseDoWebhookEvolution()).toBe("https://brizu.example");
    expect(buildWebhookUrl("dz23_3a67")).toBe(
      "https://brizu.example/api/public/evolution-webhook/dz23_3a67",
    );
  });

  it("variável só com espaços conta como ausente", () => {
    ambiente("   ");
    expect(baseDoWebhookEvolution()).toBe("https://brizu.example");
  });

  it("com a variável: o webhook usa a base dada (e a origem do site não muda)", () => {
    ambiente("http://host.docker.internal:3100");
    expect(buildWebhookUrl("dz23_3a67")).toBe(
      "http://host.docker.internal:3100/api/public/evolution-webhook/dz23_3a67",
    );
    ambiente("https://webhook.brizu.example/");
    expect(baseDoWebhookEvolution()).toBe("https://webhook.brizu.example");
  });

  it.each([
    "http://localhost:3100",
    "http://127.0.0.1:3100",
    "http://brizu-app-dev:3100",
    "http://10.0.0.5:3100",
    "http://172.20.0.3:3100",
    "http://192.168.1.10:3100",
    "http://app.internal:3100",
  ])("http aceito para host local ou da rede Docker (%s)", (base) => {
    ambiente(base);
    expect(baseDoWebhookEvolution()).toBe(new URL(base).origin);
  });

  it("o nome da instância é codificado no caminho", () => {
    ambiente("http://host.docker.internal:3100");
    expect(buildWebhookUrl("a/b c")).toBe(
      "http://host.docker.internal:3100/api/public/evolution-webhook/a%2Fb%20c",
    );
  });

  it.each([
    ["sem esquema", "host.docker.internal:3100"],
    ["esquema que não é http(s)", "ftp://host.docker.internal:3100"],
    ["javascript:", "javascript:alert(1)"],
    ["com caminho", "http://host.docker.internal:3100/api"],
    ["com consulta", "http://host.docker.internal:3100?x=1"],
    ["com consulta vazia", "http://host.docker.internal:3100/?"],
    ["com fragmento", "http://host.docker.internal:3100#a"],
    ["com credencial", "http://usuario:senha-secreta@host.docker.internal:3100"],
    ["lixo", "não é url"],
    ["http em host público (segredo em claro)", "http://app.brizu.example"],
    ["http em IP público", "http://8.8.8.8:3100"],
    ["http em 172 fora da faixa privada", "http://172.32.0.1:3100"],
  ])("recusa base inválida (%s) sem repetir o valor no erro", (_nome, valor) => {
    ambiente(valor);
    let erro: unknown;
    try {
      buildWebhookUrl("dz23_3a67");
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(Error);
    const msg = (erro as Error).message;
    expect(msg).toMatch(/^EVOLUTION_WEBHOOK_BASE_URL inválida/);
    expect(msg).not.toContain("senha-secreta");
    expect(msg).not.toContain(valor);
  });
});
