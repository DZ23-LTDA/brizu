// A ficha de saúde e o registro de leitura ficam presos à ficha do cliente. Hoje nada junta cadastros
// repetidos (a conciliação, 002840, só corrige o telefone) e nada apaga a linha de clients. Quem criar um
// desses caminhos tem de levar junto TODAS as versões e o registro de acesso, sem misturar respostas: este
// teste para a mudança até isso existir.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pasta = path.join(process.cwd(), "supabase/migrations");
const migracoes = readdirSync(pasta)
  .filter((n) => n.endsWith(".sql"))
  .map((n) => ({
    nome: n,
    // sem os comentários de linha: a regra vale para o que o banco executa
    sql: readFileSync(path.join(pasta, n), "utf8").replace(/--[^\n]*/g, ""),
  }));

const com = (padrao: RegExp) => migracoes.filter((m) => padrao.test(m.sql)).map((m) => m.nome);

describe("a ficha de saúde não se separa do cadastro", () => {
  it("lê as migrações", () => {
    expect(com(/CREATE TABLE public\.ficha_acessos/)).toHaveLength(1);
  });

  it("nenhuma migração apaga a linha de um cliente", () => {
    expect(com(/DELETE\s+FROM\s+(ONLY\s+)?(public\.)?clients\b/i)).toEqual([]);
  });

  it("nenhuma migração troca de cliente uma versão da ficha, um registro ou o registro de acesso", () => {
    expect(
      com(
        /UPDATE\s+(ONLY\s+)?(public\.)?(aesthetic_anamnesis|ficha_acessos|procedure_records)\b[^;]*\bSET\b[^;]*\bclient_id\s*=/i,
      ),
    ).toEqual([]);
  });
});
