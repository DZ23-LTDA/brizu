import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * Ordem das migrações dos Contatos do Google: o Postgres não deixa USAR um
 * valor novo de enum na mesma transação que o cria (ADD VALUE). Por isso o
 * valor CLIENT_UPSERTED nasce numa migração própria (001250) e a dos Contatos
 * (001300) só o usa. É uma regra dos ARQUIVOS de migração (vale num banco
 * novo, no replay), que o banco já migrado não tem como mostrar; por isso é
 * conferida aqui, sobre o texto, e não em tests/sql/ (que roda no banco em
 * vigor). O comportamento da fila está em
 * tests/sql/google-contatos-fila-comportamento.sql.
 */
const ler = (nome: string) => readFileSync(`supabase/migrations/${nome}`, "utf8");

describe("migrações dos Contatos do Google: o enum nasce antes de ser usado", () => {
  it("001250 cria CLIENT_UPSERTED e 001300 (que o usa) não cria valor de enum", () => {
    expect(ler("20261124001250_brizu_evento_cliente.sql")).toContain(
      "ADD VALUE IF NOT EXISTS 'CLIENT_UPSERTED'",
    );
    const contatos = ler("20261124001300_brizu_google_contatos.sql");
    expect(contatos).toContain("CLIENT_UPSERTED");
    expect(contatos).not.toMatch(/ADD\s+VALUE/i);
  });
});
