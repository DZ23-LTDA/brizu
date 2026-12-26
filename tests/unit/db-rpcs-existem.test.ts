import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

/**
 * RPC chamada pelo código que não existe no banco é falha SILENCIOSA de dados.
 *
 * Aconteceu com `pre_registration_metrics`, chamada por /platform/activations:
 * a função nunca existiu, o PostgREST devolvia PGRST202, o useQuery falhava e
 * `metrics` caía no `?? {}` — os seis contadores da página renderizavam 0 com
 * 3.343 pré-cadastros reais na tabela. A página não quebrava: ela mentia.
 *
 * O retrato é o roteiro de permissões do corte, gerado do banco com todas as migrações aplicadas:
 * ele cita, com assinatura, toda rotina de `public` que não é de extensão. No CI,
 * scripts/cutover/conferir-acl-gerado.sh reprova se ele não bater com o banco. Antes era uma lista
 * copiada à mão, que derrubava a rodada quando alguém chamava uma função existente sem anotar o nome.
 * RPC nova: crie a migração e regere o roteiro, como o rito de banco já pede.
 */
function rotinasDoRoteiro(roteiro: string): Set<string> {
  const linhas = roteiro.matchAll(/^REVOKE EXECUTE ON ROUTINE public\.([a-z0-9_]+)\(/gm);
  return new Set(Array.from(linhas, (m) => m[1] ?? ""));
}

const FUNCOES_NO_BANCO = rotinasDoRoteiro(
  readFileSync(resolve(process.cwd(), "scripts/cutover/reconciliar-acl-funcoes.sql"), "utf8"),
);

function arquivosFonte(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) arquivosFonte(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\./.test(entry)) out.push(full);
  }
  return out;
}

describe("toda RPC chamada pelo código existe no banco", () => {
  const chamadas = new Map<string, string[]>();
  for (const file of arquivosFonte(resolve(process.cwd(), "src"))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\.rpc\(\s*"([a-z0-9_]+)"/g)) {
      const nome = m[1] ?? "";
      const onde = chamadas.get(nome) ?? [];
      onde.push(file);
      chamadas.set(nome, onde);
    }
  }

  it("lê as rotinas do roteiro gerado (senão o teste não conhece o banco)", () => {
    const roteiro = [
      "-- REVOKE EXECUTE ON ROUTINE public.comentada() FROM PUBLIC;",
      "REVOKE EXECUTE ON ROUTINE public.sem_grant(uuid) FROM PUBLIC, anon, authenticated, service_role;",
      "REVOKE EXECUTE ON ROUTINE public.com_grant(uuid,text) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON ROUTINE public.com_grant(uuid,text) TO service_role;",
    ].join("\n");
    expect([...rotinasDoRoteiro(roteiro)]).toEqual(["sem_grant", "com_grant"]);
    expect(FUNCOES_NO_BANCO.size).toBeGreaterThan(400);
    expect(FUNCOES_NO_BANCO.has("rotina_que_nao_existe")).toBe(false);
  });

  it("encontrou chamadas para analisar (senão o teste é vazio)", () => {
    expect(chamadas.size).toBeGreaterThan(0);
  });

  it("nenhuma RPC chamada está ausente do banco", () => {
    const ausentes = [...chamadas.entries()]
      .filter(([nome]) => !FUNCOES_NO_BANCO.has(nome))
      .map(([nome, files]) => `${nome} <- ${files[0] ?? "?"}`);
    expect(ausentes).toEqual([]);
  });
});
