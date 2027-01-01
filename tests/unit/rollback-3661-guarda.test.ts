import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A guarda do passo 0 do rollback da 20261124003661 é o que impede apagar private.brizu_exige_contato
// enquanto a 20261124003662 estiver aplicada (brizu_clientes_que_sumiram a usa; esse é o ÚNICO consumidor
// que o rollback da 003661 não conserta sozinho — brizu_exportar_clientes ela reverte no passo 4b).
// tests/sql/rollback-3661-barra-com-3662.sql prova a CONDIÇÃO contra o catálogo; este teste prova que o
// ARQUIVO do rollback de fato carrega a guarda — senão, removê-la do arquivo passaria despercebido e o
// rollback voltaria a apagar private.brizu_exige_contato deixando clientes_que_sumiram chamando função
// inexistente (a 003662 quebraria em runtime).
const ROLLBACK = "docs/deploy/rollback/20261124003661-desfaz-lista-de-clientes-com-teto.sql";

describe("guarda de dependência no rollback da 003661", () => {
  const texto = readFileSync(ROLLBACK, "utf8");

  it("barra com a 003662 aplicada: checa brizu_clientes_que_sumiram ~ brizu_exige_contato e levanta P0001", () => {
    // a guarda específica (não um P0001 qualquer do arquivo): a condição que olha o consumidor e o objeto apagado,
    // seguida do RAISE com ERRCODE P0001. Remover o bloco DO da guarda derruba este casamento.
    expect(texto).toMatch(
      /brizu_clientes_que_sumiram[\s\S]{0,200}prosrc\s*~\s*'brizu_exige_contato'[\s\S]{0,400}ERRCODE\s*=\s*'P0001'/i,
    );
  });

  it("apaga private.brizu_exige_contato — o objeto que a guarda protege", () => {
    expect(texto).toMatch(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+private\.brizu_exige_contato/i);
  });
});
