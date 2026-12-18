import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MARCA } from "@/lib/infra/marca";
import { normalizarOrigem, origemDoSite, origensDivergentes } from "@/lib/config/publico";

// Correção 2 (parte a): a origem do site vinha de cada arquivo, cada um lendo uma
// variável diferente e repetindo o endereço da marca à mão.

describe("origemDoSite: uma fonte só para URL absoluta no servidor", () => {
  it("ordem: PUBLIC_SITE_URL, SITE_ORIGIN, PUBLIC_APP_URL, PUBLIC_APP_HOST, marca", () => {
    expect(
      origemDoSite({
        PUBLIC_SITE_URL: "https://a.com.br",
        SITE_ORIGIN: "https://b.com.br",
        PUBLIC_APP_URL: "https://c.com.br",
      }),
    ).toBe("https://a.com.br");
    expect(origemDoSite({ SITE_ORIGIN: "https://b.com.br/" })).toBe("https://b.com.br");
    expect(origemDoSite({ PUBLIC_APP_URL: "https://c.com.br/x" })).toBe("https://c.com.br");
    expect(origemDoSite({ PUBLIC_APP_HOST: "brizu.com.br" })).toBe("https://brizu.com.br");
    expect(origemDoSite({})).toBe(MARCA.origem);
  });

  it.each([
    [
      { PUBLIC_SITE_URL: "x", SITE_ORIGIN: "http://b.com.br", PUBLIC_APP_URL: "https://c.com.br" },
      "https://c.com.br",
    ],
    [
      {
        PUBLIC_SITE_URL: "x",
        SITE_ORIGIN: "",
        PUBLIC_APP_URL: "ftp://c",
        PUBLIC_APP_HOST: "d.com.br",
      },
      "https://d.com.br",
    ],
    [{ PUBLIC_APP_HOST: "127.0.0.1:3100" }, "http://127.0.0.1:3100"],
    [{ PUBLIC_SITE_URL: "http://[::1]:3100/" }, "http://[::1]:3100"],
    [{ PUBLIC_SITE_URL: "https://a.com.br/app?x=1#y" }, "https://a.com.br"],
  ])("cadeia de fallback e endereços locais: %o", (env, esperado) => {
    expect(origemDoSite(env)).toBe(esperado);
  });

  it.each(["PUBLIC_SITE_URL", "SITE_ORIGIN", "PUBLIC_APP_URL", "PUBLIC_APP_HOST"] as const)(
    "preview do Lovable em %s nunca vira origem (e não cai calado em produção)",
    (nome) => {
      for (const preview of [
        "https://abc-dev.lovable.app",
        "https://x.lovableproject.com",
        "project--abc.lovable.app",
      ]) {
        expect(normalizarOrigem(preview)).toBeNull();
        // só o preview configurado: falha fechado, não usa o domínio de produção
        expect(() => origemDoSite({ [nome]: preview })).toThrow(/nenhuma de/);
        // preview + uma origem válida em outra posição: o preview é pulado, vale a válida
        const valida = nome === "PUBLIC_APP_HOST" ? "SITE_ORIGIN" : "PUBLIC_APP_HOST";
        expect(origemDoSite({ [nome]: preview, [valida]: "outro.com.br" })).toBe(
          "https://outro.com.br",
        );
      }
    },
  );

  it("domínio legítimo com 'lovable' no nome é aceito; host www da marca é o esperado", () => {
    expect(normalizarOrigem("https://lovablebarbearia.com.br")).toBe(
      "https://lovablebarbearia.com.br",
    );
    expect(MARCA.hostWww).toBe("www.brizu.com.br");
  });

  it("detecta variáveis de origem divergentes (o deploy deve pôr o mesmo valor)", () => {
    expect(
      origensDivergentes({
        PUBLIC_SITE_URL: "https://brizu.com.br",
        SITE_ORIGIN: "https://brizu.com.br/",
        PUBLIC_APP_HOST: "brizu.com.br",
      }),
    ).toEqual([]);
    expect(
      origensDivergentes({
        PUBLIC_SITE_URL: "https://velho.com.br",
        SITE_ORIGIN: "https://brizu.com.br",
      }),
    ).toEqual(["PUBLIC_SITE_URL=https://velho.com.br", "SITE_ORIGIN=https://brizu.com.br"]);
  });

  it("valor inválido cai no próximo; http só em localhost", () => {
    expect(origemDoSite({ PUBLIC_SITE_URL: "  ", SITE_ORIGIN: "https://b.com.br" })).toBe(
      "https://b.com.br",
    );
    // configurada mas inválida: falha fechado em vez de cair no domínio de produção
    expect(() => origemDoSite({ PUBLIC_SITE_URL: "http://brizu.com.br" })).toThrow(/nenhuma de/);
    expect(() => origemDoSite({ PUBLIC_SITE_URL: "javascript:alert(1)" })).toThrow(/nenhuma de/);
    expect(() => origemDoSite({ PUBLIC_APP_URL: "http://staging.interno:8080" })).toThrow(
      /nenhuma de/,
    );
    // só espaços conta como não configurada: padrão da marca
    expect(origemDoSite({ PUBLIC_SITE_URL: "   " })).toBe(MARCA.origem);
    expect(origemDoSite({ PUBLIC_SITE_URL: "http://localhost:3100/" })).toBe(
      "http://localhost:3100",
    );
    expect(normalizarOrigem("localhost:3100")).toBe("http://localhost:3100");
    expect(normalizarOrigem("ftp://brizu.com.br")).toBeNull();
  });

  it("o domínio da marca escrito à mão só aparece onde é lista de hosts aceitos, na quantidade exata", () => {
    // Pega URL literal ("https://brizu.com.br...") e host solto entre aspas
    // ("brizu.com.br", inclusive montado por concatenação). Linha inteira de
    // comentário é ignorada. Fora daqui, use MARCA (marca.ts) ou origemDoSite().
    const literal =
      /["'`]https?:\/\/(www\.)?brizu\.com\.br(?=["'`/?#:])|["'`](www\.)?brizu\.com\.br["'`]/g;
    const ehComentario = (l: string) => /^\s*(\/\/|\*|\/\*)/.test(l);
    // prova contra falso negativo: formas proibidas são pegas, comentário não
    expect(`const url = "https://brizu.com.br";`.match(literal)).toHaveLength(1);
    expect("const u = `https://www.brizu.com.br/x?y`;".match(literal)).toHaveLength(1);
    expect(`const u = "https://" + "brizu.com.br";`.match(literal)).toHaveLength(1);
    expect(ehComentario(` * vale https://brizu.com.br`)).toBe(true);

    // Quantidade EXATA permitida por arquivo (uma nova ocorrência quebra o teste):
    // a fonte (marca.ts) e listas de hosts/origens aceitos com regra própria.
    const permitidos: Record<string, number> = {
      "lib/infra/marca.ts": 3,
      "lib/google/google-calendar.functions.ts": 2,
      "lib/google/google-calendar.server.ts": 1,
      "lib/quest/google-calendar-api.server.ts": 3,
      "lib/email/templates.ts": 2,
      "lib/infra/canonical-host.ts": 1,
      "lib/conta/consentimento.ts": 2,
      "lib/infra/pwa-register.ts": 1,
      "routes/__root.tsx": 1,
    };

    const raiz = "src";
    const contagem: Record<string, number> = {};
    for (const rel of readdirSync(raiz, { recursive: true }).map(String)) {
      const caminho = rel.replace(/\\/g, "/");
      if (!/\.(ts|tsx)$/.test(caminho)) continue;
      for (const l of readFileSync(join(raiz, rel), "utf8").split("\n")) {
        if (ehComentario(l)) continue;
        const n = l.match(literal)?.length ?? 0;
        if (n) contagem[caminho] = (contagem[caminho] ?? 0) + n;
      }
    }
    expect(contagem).toEqual(permitidos);
  });
});
