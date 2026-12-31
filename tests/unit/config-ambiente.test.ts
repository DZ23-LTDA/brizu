import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ESQUEMA,
  ambienteFiscal,
  conferirAmbienteNaPartida,
  ehDesenvolvimento,
  ehProducao,
  lerAmbiente,
  modoTesteSemBanco,
  validarAmbiente,
} from "@/lib/config/ambiente.server";
import { NOMES_PUBLICOS, lerAmbientePublico } from "@/lib/config/publico";

const SUPABASE = {
  SUPABASE_URL: "https://exemplo.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x",
};

function registro() {
  return { aviso: vi.fn<(m: string) => void>(), erro: vi.fn<(m: string) => void>() };
}

afterEach(() => vi.unstubAllEnvs());

describe("conferirAmbienteNaPartida: os 4 casos da válvula", () => {
  it("obrigatória faltando, sem válvula: falha listando os NOMES", () => {
    const r = registro();
    expect(() => conferirAmbienteNaPartida({ SUPABASE_URL: SUPABASE.SUPABASE_URL }, r)).toThrow(
      /ausentes: SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY/,
    );
  });

  it("válvula sem Supabase: sobe com aviso alto", () => {
    const r = registro();
    expect(() =>
      conferirAmbienteNaPartida({ BRIZU_TESTE_SEM_BANCO: "1", HOST: "127.0.0.1" }, r),
    ).not.toThrow();
    expect(r.erro).toHaveBeenCalledWith(expect.stringMatching(/nunca use em produção/));
  });

  it("válvula com qualquer variável do Supabase presente: falha", () => {
    const r = registro();
    expect(() =>
      conferirAmbienteNaPartida({ BRIZU_TESTE_SEM_BANCO: "1", HOST: "127.0.0.1", ...SUPABASE }, r),
    ).toThrow(/não pode conviver com o banco/);
    expect(() =>
      conferirAmbienteNaPartida(
        { BRIZU_TESTE_SEM_BANCO: "1", HOST: "127.0.0.1", SB_SERVICE_ROLE_KEY: "x" },
        r,
      ),
    ).toThrow(/SB_SERVICE_ROLE_KEY/);
  });

  it("válvula com o Supabase embutido no build (VITE_*): falha, sem mostrar o valor", () => {
    const r = registro();
    const embutida = "https://projeto-real.supabase.co";
    let msg = "";
    try {
      conferirAmbienteNaPartida(
        { BRIZU_TESTE_SEM_BANCO: "1", HOST: "127.0.0.1", VITE_SUPABASE_URL: embutida },
        r,
      );
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toMatch(/VITE_SUPABASE_URL/);
    expect(msg).not.toContain(embutida);
  });

  it("tudo presente, sem válvula: sobe sem aviso", () => {
    const r = registro();
    expect(() => conferirAmbienteNaPartida({ ...SUPABASE }, r)).not.toThrow();
    expect(r.aviso).not.toHaveBeenCalled();
    expect(r.erro).not.toHaveBeenCalled();
  });
});

describe("válvula fora do endereço local (cópia por engano para produção)", () => {
  it.each([["0.0.0.0"], [""], ["brizu.com.br"]])("HOST=%s com a válvula: falha", (host) => {
    expect(() =>
      conferirAmbienteNaPartida({ BRIZU_TESTE_SEM_BANCO: "1", HOST: host }, registro()),
    ).toThrow(/só vale escutando no endereço local/);
  });

  it("NITRO_HOST vence o HOST, como no Nitro: HOST local com NITRO_HOST=0.0.0.0 falha", () => {
    expect(() =>
      conferirAmbienteNaPartida(
        { BRIZU_TESTE_SEM_BANCO: "1", HOST: "127.0.0.1", NITRO_HOST: "0.0.0.0" },
        registro(),
      ),
    ).toThrow(/só vale escutando no endereço local/);
    expect(() =>
      conferirAmbienteNaPartida(
        { BRIZU_TESTE_SEM_BANCO: "1", HOST: "0.0.0.0", NITRO_HOST: "127.0.0.1" },
        registro(),
      ),
    ).not.toThrow();
  });

  it("HOST ausente com a válvula: falha", () => {
    expect(() => conferirAmbienteNaPartida({ BRIZU_TESTE_SEM_BANCO: "1" }, registro())).toThrow(
      /só vale escutando no endereço local/,
    );
  });
});

describe("regras da conferência", () => {
  it("a chave de serviço aceita o nome alternativo SB_SERVICE_ROLE_KEY", () => {
    const { SUPABASE_SERVICE_ROLE_KEY: _fora, ...resto } = SUPABASE;
    expect(validarAmbiente({ ...resto, SB_SERVICE_ROLE_KEY: "x" }).faltando).toEqual([]);
  });

  it("NOME= vazio ou só espaços conta como ausente", () => {
    expect(validarAmbiente({ ...SUPABASE, SUPABASE_URL: "" }).faltando).toEqual(["SUPABASE_URL"]);
    expect(validarAmbiente({ ...SUPABASE, SUPABASE_URL: "   " }).faltando).toEqual([
      "SUPABASE_URL",
    ]);
  });

  it("válvula com valor diferente de 1 derruba a partida", () => {
    expect(() => conferirAmbienteNaPartida({ BRIZU_TESTE_SEM_BANCO: "true" }, registro())).toThrow(
      /só aceita "1"/,
    );
  });

  it("opcional com formato errado só avisa, com o nome e SEM o valor", () => {
    const r = registro();
    const segredoNaUrl = "nao-e-url-segredo-123";
    conferirAmbienteNaPartida(
      { ...SUPABASE, EVOLUTION_API_URL: segredoNaUrl, HSTS_ENABLED: "sim" },
      r,
    );
    const msg = r.aviso.mock.calls[0]?.[0] ?? "";
    expect(msg).toMatch(/EVOLUTION_API_URL/);
    expect(msg).toMatch(/HSTS_ENABLED/);
    expect(msg).not.toContain(segredoNaUrl);
  });

  it('booleano em maiúsculas avisa (o código compara com "true")', () => {
    expect(validarAmbiente({ ...SUPABASE, HSTS_ENABLED: "True" }).invalidas).toEqual([
      "HSTS_ENABLED (use true ou false, em minúsculas)",
    ]);
  });

  it("OTP_WA_INSTANCE com nome de estabelecimento avisa na partida, sem mostrar o nome (R64)", () => {
    const r = registro();
    const nome = "dz23_000000000000400080000000_r2";
    conferirAmbienteNaPartida({ ...SUPABASE, OTP_WA_INSTANCE: nome }, r);
    expect(r.aviso).toHaveBeenCalledTimes(1);
    const msg = r.aviso.mock.calls[0]?.[0] ?? "";
    expect(msg).toMatch(/OTP_WA_INSTANCE \(nome reservado a estabelecimento/);
    expect(msg).not.toContain(nome);
    expect(validarAmbiente({ ...SUPABASE, OTP_WA_INSTANCE: "plataforma-otp" }).invalidas).toEqual(
      [],
    );
  });

  it("variável do build (VITE_*) não é conferida na partida", () => {
    expect(validarAmbiente({ ...SUPABASE, VITE_SUPABASE_URL: "lixo" }).invalidas).toEqual([]);
  });

  it("a mensagem de falha nunca traz valor de segredo", () => {
    try {
      conferirAmbienteNaPartida(
        {
          BRIZU_TESTE_SEM_BANCO: "1",
          HOST: "127.0.0.1",
          SUPABASE_SERVICE_ROLE_KEY: "sb_secret_vazaria",
        },
        registro(),
      );
    } catch (e) {
      expect(String(e)).not.toContain("sb_secret_vazaria");
      return;
    }
    throw new Error("devia ter lançado");
  });
});

describe("leitura na hora", () => {
  it("lerAmbiente lê o valor atual e trata vazio como ausente", () => {
    vi.stubEnv("HSTS_ENABLED", "true");
    expect(lerAmbiente("HSTS_ENABLED")).toBe("true");
    vi.stubEnv("HSTS_ENABLED", "");
    expect(lerAmbiente("HSTS_ENABLED")).toBeUndefined();
  });

  it("o /health mostra a marca do modo de teste sem banco, e só com a válvula", async () => {
    const { createReadinessResponse } = await import("@/lib/infra/health.server");
    // zera o domínio supabase inteiro do esquema (inclui VITE_*, que o .env.local traz no PC)
    for (const [n, regra] of Object.entries(ESQUEMA)) {
      if (regra.dominio === "supabase") vi.stubEnv(n, "");
    }
    vi.stubEnv("BRIZU_TESTE_SEM_BANCO", "1");
    const comValvula = await (await createReadinessResponse()).json();
    expect(comValvula.modo).toBe("teste-sem-banco-nunca-em-producao");
    vi.stubEnv("BRIZU_TESTE_SEM_BANCO", "");
    const semValvula = await (await createReadinessResponse()).json();
    expect(semValvula.modo).toBeUndefined();
  });

  it("modoTesteSemBanco só com a válvula em 1", () => {
    expect(modoTesteSemBanco({ BRIZU_TESTE_SEM_BANCO: "1" })).toBe(true);
    expect(modoTesteSemBanco({ BRIZU_TESTE_SEM_BANCO: "true" })).toBe(false);
    expect(modoTesteSemBanco({})).toBe(false);
    // com o banco presente, a marca nunca anuncia "sem banco"
    expect(modoTesteSemBanco({ BRIZU_TESTE_SEM_BANCO: "1", SUPABASE_URL: "https://x.co" })).toBe(
      false,
    );
  });
});

describe("leitor público (arquivos que rodam também no navegador)", () => {
  it("todo nome público está no ESQUEMA e não é do build", () => {
    for (const nome of NOMES_PUBLICOS) {
      expect(nome in ESQUEMA, nome).toBe(true);
      expect(nome.startsWith("VITE_"), nome).toBe(false);
    }
  });

  it("lista FECHADA de nomes públicos: entrar um nome novo exige mudar este teste e revisar", () => {
    // Estes valores podem chegar ao navegador (ex.: o preconnect do __root vai no
    // HTML). Nome novo só entra aqui depois de conferir que não é segredo.
    expect([...NOMES_PUBLICOS].sort()).toEqual([
      "INDEXNOW_KEY",
      "PUBLIC_APP_HOST",
      "PUBLIC_APP_URL",
      "PUBLIC_SITE_URL",
      "SITE_ORIGIN",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_URL",
    ]);
  });

  it("só as funções puras revisadas usam ambienteDoProcesso (ambiente inteiro)", () => {
    // Rota ou arquivo novo que pegue o ambiente inteiro escaparia da regra da A3
    // (segredo só pelo auxiliar); por isso a lista é fechada.
    const consumidores = arquivosDe("src").filter(
      (f) =>
        !f.endsWith("src/lib/config/ambiente.server.ts") &&
        /\bambienteDoProcesso\b/.test(readFileSync(f, "utf8")),
    );
    expect(consumidores.sort()).toEqual(
      [
        "src/lib/conta/passkeys.functions.ts",
        "src/lib/conta/segundo-fator.server.ts",
        "src/lib/infra/push.server.ts",
        "src/lib/financeiro/cobranca-cliente.server.ts",
        "src/lib/financeiro/stripe.server.ts",
      ].sort(),
    );
  });

  it("só os arquivos revisados usam o leitor público", () => {
    const consumidores = arquivosDe("src").filter(
      (f) =>
        !f.endsWith("src/lib/config/publico.ts") &&
        /\blerAmbientePublico\b/.test(readFileSync(f, "utf8")),
    );
    expect(consumidores.sort()).toEqual(
      [
        "src/lib/conta/contexto-da-sessao.server.ts",
        // só a URL e a chave publicável, para ler a sessão com o token de quem chama
        "src/lib/conta/sessao-do-bearer.server.ts",
        "src/integrations/supabase/client.ts",
        // só SUPABASE_URL, com o mesmo fallback do client.ts: a URL pública da foto própria
        "src/lib/conta/foto-de-perfil-url.ts",
        "src/lib/infra/public-url.ts",
        "src/routes/[.]well-known/indexnow[.]txt.ts",
        "src/routes/__root.tsx",
      ].sort(),
    );
  });

  it("lê na hora e trata vazio ou só espaços como ausente", () => {
    vi.stubEnv("INDEXNOW_KEY", "abc12345");
    expect(lerAmbientePublico("INDEXNOW_KEY")).toBe("abc12345");
    vi.stubEnv("INDEXNOW_KEY", "   ");
    expect(lerAmbientePublico("INDEXNOW_KEY")).toBeUndefined();
  });

  it("sem process (navegador) devolve undefined sem lançar", () => {
    vi.stubGlobal("process", undefined);
    try {
      expect(lerAmbientePublico("SUPABASE_URL")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("modo de execução (NODE_ENV): lido na hora, só pelo módulo de configuração", () => {
  it.each([
    ["production", true, false],
    ["development", false, true],
    ["test", false, false],
    ["", false, false],
  ])("NODE_ENV=%j: ehProducao=%s, ehDesenvolvimento=%s", (valor, producao, desenvolvimento) => {
    vi.stubEnv("NODE_ENV", valor);
    expect(ehProducao()).toBe(producao);
    expect(ehDesenvolvimento()).toBe(desenvolvimento);
  });

  // só os dois arquivos de configuração e o store-links (navegador e servidor) leem o processo
  const PODEM_LER_PROCESS_ENV = [
    "src/lib/config/ambiente.server.ts",
    "src/lib/config/publico.ts",
    "src/lib/mobile/store-links.ts",
  ];

  it("nenhum arquivo de src lê process.env fora do módulo de configuração (store-links, que roda no navegador e no servidor, fica)", () => {
    const fora = arquivosDe("src").filter(
      (f) =>
        !PODEM_LER_PROCESS_ENV.includes(f) &&
        /\bprocess(\.env\b|\s*\[\s*["']env["']\s*\])/.test(readFileSync(f, "utf8")),
    );
    expect(fora.sort()).toEqual([]);
  });
});

describe("ambienteFiscal: padrão seguro, produção só com valor exato", () => {
  it("ausente, vazio ou qualquer outro valor fica em homologação", () => {
    expect(ambienteFiscal()).toBe("homologacao");
    for (const v of ["", "  ", "homologacao", "PRODUCAO", "producao ", "prod", "1", "true"]) {
      vi.stubEnv("FISCAL_AMBIENTE", v);
      expect(ambienteFiscal()).toBe("homologacao");
    }
  });

  it("só 'producao' exato liga produção", () => {
    vi.stubEnv("FISCAL_AMBIENTE", "producao");
    expect(ambienteFiscal()).toBe("producao");
  });
});

function arquivosDe(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(dir, e.name).replaceAll("\\", "/");
    if (e.isDirectory()) return arquivosDe(caminho);
    return /\.tsx?$/.test(e.name) ? [caminho] : [];
  });
}
