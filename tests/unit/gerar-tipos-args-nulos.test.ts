import { describe, expect, it } from "vitest";
// @ts-expect-error — .mjs sem tipos; só exercitamos argumentosNulos/aplicarNulos
import { argumentosNulos, aplicarNulos } from "../../scripts/gerar-tipos-supabase.mjs";

// O gerador preserva o `| null` curado dos args de função ao regenerar o types.ts.
// Antes, o parser era por recuo de linha e perdia toda função que o prettier colapsou
// numa linha só — e cada regeneração perdia mais, deixando o tsc vermelho em quem
// passava null. Agora é agnóstico ao formato (colapsado e multilinha).

const BASE = `
    Functions: {
      brizu_colapsada: { Args: { _a: string; _b: string | null }; Returns: Json }
      brizu_multi: {
        Args: { _c: string; _d: string | null }
        Returns: string | null
      }
      brizu_sem_null: { Args: { _e: string }; Returns: Json }
    }
  }
`;

// Como o postgres-meta gera: Args numa linha só, sem o `| null` curado.
const GERADO = `
    Functions: {
      brizu_colapsada: {
        Args: { _a: string; _b: string }
        Returns: Json
      }
      brizu_multi: {
        Args: { _c: string; _d: string }
        Returns: string
      }
      brizu_sem_null: {
        Args: { _e: string }
        Returns: Json
      }
    }
  }
`;

describe("gerador de tipos: preserva o | null curado dos args", () => {
  it("argumentosNulos acha os args nuláveis em função colapsada E multilinha", () => {
    const nulos = argumentosNulos(BASE);
    expect(nulos.has("brizu_colapsada._b")).toBe(true); // colapsada numa linha
    expect(nulos.has("brizu_multi._d")).toBe(true); // multilinha
    expect(nulos.has("brizu_multi.<retorno>")).toBe(true); // retorno escalar nulável
    expect(nulos.has("brizu_colapsada._a")).toBe(false);
    expect(nulos.has("brizu_sem_null._e")).toBe(false);
  });

  it("aplicarNulos reaplica o | null no texto gerado (Args em uma linha)", () => {
    const nulos = argumentosNulos(BASE);
    const { texto, aplicados } = aplicarNulos(GERADO, nulos);
    expect(texto).toContain("_b: string | null");
    expect(texto).toContain("_d: string | null");
    expect(texto).toMatch(/Returns: string \| null/);
    // não toca em args não nuláveis
    expect(texto).toContain("_a: string");
    expect(texto).not.toContain("_a: string | null");
    expect(texto).toContain("_e: string");
    expect(texto).not.toContain("_e: string | null");
    // 2 args + 1 retorno
    expect(aplicados).toBe(3);
  });

  it("não duplica | null se o gerado já tiver", () => {
    const nulos = argumentosNulos(BASE);
    const jaTem = `      brizu_colapsada: {\n        Args: { _a: string; _b: string | null }\n        Returns: Json\n      }\n`;
    const { texto } = aplicarNulos(jaTem, nulos);
    expect(texto.match(/\| null/g)?.length).toBe(1);
  });

  it("é idempotente: aplicar duas vezes não muda o texto", () => {
    const nulos = argumentosNulos(BASE);
    const um = aplicarNulos(GERADO, nulos).texto;
    const dois = aplicarNulos(um, nulos).texto;
    expect(dois).toBe(um);
  });

  it("lê os argumentos e as colunas devolvidas separados só por quebra de linha, como no types.ts", () => {
    const versionado = `
      brizu_linhas: {
        Args: {
          _a: string
          _b: string | null
        }
        Returns: {
          id: string
          quem: string | null
        }[]
      }
      brizu_escalar_sem_args: { Args: never; Returns: string | null }
      brizu_registro: {
        Args: {
          _r: Record<string, unknown> | null
        }
        Returns: Json
      }
      brizu_sem_args: {
        Args: never
        Returns: {
          vence_em: string | null
        }[]
      }
`;
    const nulos = argumentosNulos(versionado);
    expect([...nulos].sort()).toEqual([
      "brizu_escalar_sem_args.<retorno>",
      "brizu_linhas.<retorno>.quem",
      "brizu_linhas._b",
      "brizu_registro._r",
      "brizu_sem_args.<retorno>.vence_em",
    ]);
    // regerado sem as marcas, volta igual ao versionado
    expect(aplicarNulos(versionado.replaceAll(" | null", ""), nulos).texto).toBe(versionado);
  });
});
