// A ficha de saúde e o registro de leitura ficam presos à ficha do cliente. Hoje nada junta cadastros
// repetidos (a conciliação, 002840, só corrige o telefone), e só o desfazer da importação (003325) apaga a linha
// de clients, e só da ficha sem linha em nenhuma tabela que aponte para ela. Quem criar outro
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

  it("só o desfazer da importação apaga a linha de um cliente, e depois de procurar uso", () => {
    const apaga = /DELETE\s+FROM\s+(ONLY\s+)?(public\.)?clients\b/gi;
    expect(com(new RegExp(apaga.source, "i"))).toEqual([
      "20261124003597_brizu_importar_clientes.sql",
    ]);
    // a prova de que ficha de saúde e registro de leitura prendem o cadastro: tests/sql/importar-clientes.sql
    const { sql } = migracoes.find((m) => m.nome.startsWith("20261124003597"))!;
    expect(sql.match(apaga)).toHaveLength(1);
    expect(sql).toContain("DELETE FROM public.clients c WHERE c.id = ANY (v_livres)");
    expect(sql.indexOf("k.confrelid = 'public.clients'::regclass")).toBeGreaterThan(0);
    expect(sql.indexOf("k.confrelid = 'public.clients'::regclass")).toBeLessThan(sql.search(apaga));
  });

  it("nenhuma migração troca de cliente uma versão da ficha, um registro ou o registro de acesso", () => {
    expect(
      com(
        /UPDATE\s+(ONLY\s+)?(public\.)?(aesthetic_anamnesis|ficha_acessos|procedure_records)\b[^;]*\bSET\b[^;]*\bclient_id\s*=/i,
      ),
    ).toEqual([]);
  });
});
