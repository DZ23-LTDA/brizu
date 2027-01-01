import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Dado de saúde (LGPD art. 11) não sai do caminho da ficha: nada de log, push, e-mail ou assistente. Este teste
 * varre o código do app e das funções de borda. Quem precisar ler a ficha num arquivo novo declara o arquivo aqui,
 * e a revisão olha para onde o dado vai.
 */
const RAIZ = join(__dirname, "..", "..");

const PORTAS =
  /aesthetic_anamnesis|procedure_records|recommended_returns|ficha_acessos|ficha_config_loja|client_consents|before_after_photos|brizu_ficha_(ler|gravar|sinais|config)|brizu_registro_(ler|gravar)|ficha-saude|registro-atendimento|ficha-blocos/;

const PERMITIDOS = [
  "src/components/admin/ficha-de-saude.tsx",
  "src/lib/clientes/ficha-saude-formulario.ts",
  "src/lib/clientes/ficha-saude-rpc.ts",
  "src/lib/clientes/ficha-saude.ts",
  "src/lib/clientes/registro-atendimento-rpc.ts",
  "src/lib/clientes/registro-atendimento.ts",
  "src/lib/loja/ficha-blocos.ts",
  // só pergunta se uma foto ainda é usada (before_after_photos.storage_path), sem ler a ficha
  "src/lib/loja/onde-ha-foto.ts",
];

/** Gerado do banco: só tipos, sem código que rode. */
const GERADOS = ["src/integrations/supabase/types.ts"];

function arquivos(pasta: string): string[] {
  return readdirSync(join(RAIZ, pasta), { withFileTypes: true }).flatMap((e) => {
    const caminho = `${pasta}/${e.name}`;
    if (e.isDirectory()) return arquivos(caminho);
    return /\.(ts|tsx)$/.test(e.name) ? [caminho] : [];
  });
}

const ler = (caminho: string) => readFileSync(join(RAIZ, caminho), "utf8");

describe("ficha de saúde não vaza para fora do caminho dela", () => {
  // Funções de borda ainda não existem no repositório: entram na varredura no dia em que a pasta aparecer.
  const todos = ["src", "supabase/functions"]
    .filter((p) => existsSync(join(RAIZ, p)))
    .flatMap(arquivos);

  it("só os arquivos declarados tocam as tabelas, as rotinas e os módulos da ficha", () => {
    expect(todos.length).toBeGreaterThan(100);
    const tocam = todos
      .filter((c) => !GERADOS.includes(c) && PORTAS.test(ler(c)))
      .map((c) => relative(RAIZ, join(RAIZ, c)).replaceAll("\\", "/"));
    expect(tocam.sort()).toEqual([...PERMITIDOS].sort());
  });

  it.each(PERMITIDOS)("%s não escreve em log e não importa envio nem assistente", (caminho) => {
    const texto = ler(caminho);
    expect(texto).not.toMatch(/console\s*\.|logger|captureException|Sentry/);
    const imports = [...texto.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    for (const de of imports)
      expect(de).not.toMatch(/sofia|whatsapp|push|e-?mail|notifica|sms|webhook|\/ai\//i);
  });
});
