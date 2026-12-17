import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  STRIPE_SIMULADA,
  conferirAmbienteNaPartida,
  conferirStripeSimulada,
} from "@/lib/config/ambiente.server";
import { ErroConfigStripe, createStripeClient } from "@/lib/financeiro/stripe.server";

// A2 (G0 da J6): a válvula STRIPE_API_SIMULADA_URL aponta o cliente da Stripe para
// a Stripe SIMULADA local do e2e. Em produção ela nunca pode valer: presente, só
// com as seis condições juntas; senão a partida do servidor falha e toda criação
// do cliente da Stripe também.

const CHAVE = `sk_test_e2e${"ab12".repeat(8)}`;
const SEGREDO = `whsec_e2e${"cd34".repeat(8)}`;
const URL_OK = "http://127.0.0.1:4020";

/** O ambiente local completo do e2e (as seis condições). */
const local = (extra: Record<string, string | undefined> = {}) => ({
  [STRIPE_SIMULADA]: URL_OK,
  HOST: "127.0.0.1",
  STRIPE_ENV: "sandbox",
  STRIPE_SANDBOX_API_KEY: CHAVE,
  PAYMENTS_SANDBOX_WEBHOOK_SECRET: SEGREDO,
  ...extra,
});

const recusa = (fonte: Record<string, string | undefined>) => {
  try {
    conferirStripeSimulada(fonte);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "aceita";
};

describe("conferirStripeSimulada: a válvula só vale com as seis condições", () => {
  it("ausente (ou vazia): a Stripe de verdade, nada muda", () => {
    expect(conferirStripeSimulada({})).toEqual({ simulada: false });
    expect(conferirStripeSimulada({ [STRIPE_SIMULADA]: "  " })).toEqual({ simulada: false });
  });

  it("com as seis condições: o host, a porta e o protocolo da simulada local", () => {
    expect(conferirStripeSimulada(local())).toEqual({
      simulada: true,
      host: "127.0.0.1",
      port: 4020,
      protocol: "http",
    });
    expect(
      conferirStripeSimulada(local({ [STRIPE_SIMULADA]: "http://localhost:4021/", HOST: "::1" })),
    ).toMatchObject({ host: "localhost", port: 4021 });
  });

  it("1. servidor fora do endereço local (produção escuta em 0.0.0.0): recusada", () => {
    expect(recusa(local({ HOST: "0.0.0.0" }))).toMatch(/não escuta no endereço local/);
    expect(recusa(local({ HOST: undefined }))).toMatch(/não escuta no endereço local/);
    // NITRO_HOST manda sobre HOST, como no Nitro
    expect(recusa(local({ NITRO_HOST: "0.0.0.0" }))).toMatch(/não escuta no endereço local/);
  });

  it("2. URL que não é http local, com caminho, consulta, credencial ou sem porta: recusada", () => {
    for (const url of [
      "https://127.0.0.1:4020",
      "http://10.0.0.5:4020",
      "http://api.stripe.com:80",
      "http://127.0.0.1:4020/v1",
      "http://127.0.0.1:4020/?x=1",
      "http://u:s@127.0.0.1:4020",
      "http://127.0.0.1",
      "http://[::1]:4020",
      "http://127.0.0.2:4020",
      "isto não é url",
    ]) {
      expect(recusa(local({ [STRIPE_SIMULADA]: url })), url).toMatch(/não é http:\/\/127\.0\.0\.1/);
    }
  });

  it("3. STRIPE_ENV que não é sandbox declarado: recusada", () => {
    expect(recusa(local({ STRIPE_ENV: undefined }))).toMatch(/STRIPE_ENV não está declarado/);
    expect(recusa(local({ STRIPE_ENV: "live" }))).toMatch(/STRIPE_ENV não está declarado/);
  });

  it("4. qualquer chave live configurada: recusada", () => {
    expect(recusa(local({ STRIPE_LIVE_API_KEY: "sk_live_x" }))).toMatch(/chave live/);
    expect(recusa(local({ STRIPE_SECRET_KEY: "rk_live_x" }))).toMatch(/chave live/);
  });

  it("5. chave fora do formato do e2e (inclusive uma de teste de verdade): recusada", () => {
    expect(recusa(local({ STRIPE_SANDBOX_API_KEY: "sk_test_51Abc" }))).toMatch(
      /fora do formato do e2e.*STRIPE_SANDBOX_API_KEY/,
    );
    expect(recusa(local({ STRIPE_SECRET_KEY: "sk_test_51Abc" }))).toMatch(
      /fora do formato do e2e.*STRIPE_SECRET_KEY/,
    );
    expect(recusa(local({ STRIPE_SANDBOX_API_KEY: undefined }))).toMatch(/nenhuma chave da Stripe/);
    expect(recusa(local({ STRIPE_SANDBOX_API_KEY: "sk_test_e2eXYZ" }))).toMatch(
      /fora do formato do e2e/,
    );
  });

  it("6. segredo do webhook fora do formato do e2e, ou segredo live: recusada", () => {
    expect(recusa(local({ PAYMENTS_SANDBOX_WEBHOOK_SECRET: "whsec_abc123" }))).toMatch(
      /PAYMENTS_SANDBOX_WEBHOOK_SECRET fora do formato do e2e/,
    );
    expect(recusa(local({ PAYMENTS_SANDBOX_WEBHOOK_SECRET: undefined }))).toMatch(
      /PAYMENTS_SANDBOX_WEBHOOK_SECRET fora do formato do e2e/,
    );
    expect(recusa(local({ PAYMENTS_LIVE_WEBHOOK_SECRET: "whsec_live" }))).toMatch(
      /segredo de webhook live/,
    );
  });

  it("produção atrás de proxy (NODE_ENV production, escuta em 127.0.0.1, sandbox e a chave do e2e), mas com o segredo de webhook de verdade: recusada", () => {
    expect(
      recusa(local({ NODE_ENV: "production", PAYMENTS_SANDBOX_WEBHOOK_SECRET: "whsec_real123" })),
    ).toMatch(/recusada/);
  });

  it("a recusa diz só NOMES, nunca valores", () => {
    const msg = recusa(
      local({ HOST: "0.0.0.0", STRIPE_SANDBOX_API_KEY: "sk_test_51SEGREDO", STRIPE_ENV: "live" }),
    );
    expect(msg).not.toContain("SEGREDO");
    expect(msg).not.toContain("0.0.0.0");
    expect(msg).not.toContain("4020");
  });
});

describe("partida do servidor de produção (bloqueadora)", () => {
  const producao = {
    SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "pk",
    SUPABASE_SERVICE_ROLE_KEY: "sr",
    HOST: "0.0.0.0",
    STRIPE_ENV: "live",
    STRIPE_LIVE_API_KEY: "sk_live_x",
  };
  const registro = () => ({ aviso: vi.fn(), erro: vi.fn() });

  it("a válvula copiada para produção derruba a partida", () => {
    expect(() =>
      conferirAmbienteNaPartida({ ...producao, [STRIPE_SIMULADA]: URL_OK }, registro()),
    ).toThrow(/STRIPE_API_SIMULADA_URL recusada/);
  });

  it("produção sem a válvula sobe como antes", () => {
    expect(() => conferirAmbienteNaPartida(producao, registro())).not.toThrow();
  });

  it("o app de e2e local sobe com a válvula, e o log avisa que ela está ligada", () => {
    const erro = vi.fn();
    expect(() =>
      conferirAmbienteNaPartida(
        { ...producao, ...local(), STRIPE_LIVE_API_KEY: undefined },
        { aviso: vi.fn(), erro },
      ),
    ).not.toThrow();
    expect(erro).toHaveBeenCalledWith(expect.stringMatching(/STRIPE SIMULADA/));
  });
});

describe("createStripeClient confere a válvula a cada criação", () => {
  afterEach(() => vi.unstubAllEnvs());
  const ambiente = (v: Record<string, string>) => {
    for (const n of [
      STRIPE_SIMULADA,
      "HOST",
      "NITRO_HOST",
      "STRIPE_ENV",
      "STRIPE_SANDBOX_API_KEY",
      "STRIPE_LIVE_API_KEY",
      "STRIPE_SECRET_KEY",
      "PAYMENTS_SANDBOX_WEBHOOK_SECRET",
      "PAYMENTS_LIVE_WEBHOOK_SECRET",
    ]) {
      vi.stubEnv(n, v[n] ?? "");
    }
  };
  const campo = (c: unknown, k: string) =>
    (c as { getApiField(k: string): unknown }).getApiField(k);
  const codigo = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return e instanceof ErroConfigStripe ? e.code : `outro: ${String(e)}`;
    }
    return "sem erro";
  };

  it("sem a válvula: a Stripe de verdade (api.stripe.com, https)", () => {
    ambiente({ STRIPE_ENV: "sandbox", STRIPE_SANDBOX_API_KEY: "sk_test_51Abc" });
    const c = createStripeClient("sandbox");
    expect(campo(c, "host")).toBe("api.stripe.com");
    expect(campo(c, "protocol")).toBe("https");
  });

  it("com as seis condições: fala só com a simulada local", () => {
    ambiente(local() as Record<string, string>);
    const c = createStripeClient("sandbox");
    expect(campo(c, "host")).toBe("127.0.0.1");
    expect(campo(c, "port")).toBe(4020);
    expect(campo(c, "protocol")).toBe("http");
    expect(campo(c, "maxNetworkRetries")).toBe(0);
  });

  it("com a válvula, o ambiente live é sempre recusado", () => {
    ambiente(local() as Record<string, string>);
    expect(codigo(() => createStripeClient("live"))).toBe("STRIPE_SIMULADA_RECUSADA");
  });

  it("com a válvula e uma condição faltando: recusado, sem cair na Stripe de verdade", () => {
    ambiente({ ...(local() as Record<string, string>), HOST: "0.0.0.0" });
    expect(codigo(() => createStripeClient("sandbox"))).toBe("STRIPE_SIMULADA_RECUSADA");
    ambiente({ ...(local() as Record<string, string>), STRIPE_SANDBOX_API_KEY: "sk_test_51Abc" });
    expect(codigo(() => createStripeClient("sandbox"))).toBe("STRIPE_SIMULADA_RECUSADA");
  });
});

describe("a válvula é só do servidor", () => {
  const RAIZ = join(__dirname, "..", "..");
  function arquivos(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? arquivos(p) : /\.(ts|tsx|js|mjs)$/.test(n) ? [p] : [];
    });
  }

  it("só arquivos .server.ts de src citam a válvula (nenhum código de cliente a lê)", () => {
    const citam = arquivos(join(RAIZ, "src"))
      .filter((p) => /STRIPE_API_SIMULADA_URL|STRIPE_SIMULADA\b/.test(readFileSync(p, "utf8")))
      .map((p) => p.slice(RAIZ.length + 1).replaceAll("\\", "/"))
      .sort();
    expect(citam).toContain("src/lib/config/ambiente.server.ts");
    expect(citam.filter((p) => !p.endsWith(".server.ts"))).toEqual([]);
  });

  it("não existe versão VITE_ da válvula em src, no vite.config nem nos modelos de ambiente", () => {
    const onde = [
      ...arquivos(join(RAIZ, "src")),
      join(RAIZ, "vite.config.ts"),
      join(RAIZ, ".env.example"),
      join(RAIZ, ".env.production.example"),
    ];
    const comVite = onde.filter((p) =>
      readFileSync(p, "utf8").includes("VITE_STRIPE_API_SIMULADA"),
    );
    expect(comVite).toEqual([]);
  });
});

describe("roteiro de deploy", () => {
  it("a ausência da válvula é bloqueadora, ao lado da válvula sem banco", () => {
    const roteiro = readFileSync(
      join(__dirname, "..", "..", "docs", "deploy", "roteiro-de-deploy.md"),
      "utf8",
    );
    expect(roteiro).toMatch(/`STRIPE_API_SIMULADA_URL` \*\*ausente\*\* \(bloqueador/);
    expect(roteiro).toMatch(/`BRIZU_TESTE_SEM_BANCO` \*\*ausente\*\*/);
  });
});
