import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODIGOS_DE_ATIVACAO, mensagemDeAtivacao } from "@/lib/loja/mensagem-de-ativacao";

// A página /ativar/$token traduz TODO código que a abertura do convite e a
// reivindicação devolvem (pendência da auditoria da migração 20261124002050).
// Os códigos são lidos das fontes, para que um código novo sem tradução derrube
// este teste.

const servidor = readFileSync("src/lib/plataforma/pre-registration.server.ts", "utf8");
const abertura = readFileSync(
  "supabase/migrations/20261124002050_brizu_convite_pre_cadastro_atomico.sql",
  "utf8",
);
const reivindicacao = readFileSync(
  "supabase/migrations/20261124001360_brizu_teste_gratis_7_dias.sql",
  "utf8",
);
const comRamo = readFileSync("supabase/migrations/20261124003451_brizu_ramo_sem_chute.sql", "utf8");
const limite = readFileSync("src/lib/infra/rate-limit.server.ts", "utf8");

function codigos(texto: string, padrao: RegExp): string[] {
  return [...texto.matchAll(padrao)].map((m) => m[1]!);
}

describe("mensagemDeAtivacao", () => {
  it("cobre os códigos da abertura e da reivindicação no servidor", () => {
    // da abertura (inspectPreRegistrationToken) até o fim da reivindicação
    // (claimPreRegistration): os marcadores têm de existir e estar em ordem
    const inicio = servidor.indexOf("export async function inspectPreRegistrationToken");
    const fim = servidor.indexOf("export const listPreRegistrations");
    expect(inicio).toBeGreaterThanOrEqual(0);
    expect(fim).toBeGreaterThan(inicio);
    const trecho = servidor.slice(inicio, fim);
    expect(trecho).toContain("export const claimPreRegistration");
    // qualquer código, com qualquer prefixo: `error: "x"`, `Error("x")` e os
    // itens das listas `[...] as const` (códigos aceitos da abertura)
    const listas = [...trecho.matchAll(/\[([^\]]*)\]\s*as const/g)].map((m) => m[1]!).join(" ");
    const achados = [
      ...codigos(trecho, /error:\s*"([a-z]+(?:_[a-z]+)+)"/g),
      ...codigos(trecho, /Error\("([a-z]+(?:_[a-z]+)+)"\)/g),
      ...codigos(listas, /"([a-z]+(?:_[a-z]+)+)"/g),
    ];
    expect(listas).toContain("invite_expired");
    expect(achados).toEqual(
      expect.arrayContaining(["invite_not_found", "invite_lookup_failed", "rate_limit_exceeded"]),
    );
    for (const c of new Set(achados)) expect(CODIGOS_DE_ATIVACAO, c).toContain(c);
  });

  it("cobre os códigos da RPC de abertura e da reivindicação", () => {
    const doBanco = [
      ...codigos(abertura, /'error',\s*'([a-z_]+)'/g),
      ...codigos(comRamo, /NULL::uuid, '(ramo_[a-z_]+)'/g),
      ...codigos(
        reivindicacao,
        /'((?:invite|pre_registration|already|ownership|slug|forbidden|invalid)_[a-z_]+)'/g,
      ),
    ];
    expect(doBanco.length).toBeGreaterThanOrEqual(8);
    expect(doBanco).toContain("ramo_required");
    for (const c of new Set(doBanco)) expect(CODIGOS_DE_ATIVACAO, c).toContain(c);
  });

  it("cobre o limite da API pública", () => {
    expect(limite).toContain('"rate_limit_exceeded"');
    // sem botão imediato: cada clique conta no limite e prolongaria o 429
    expect(mensagemDeAtivacao("rate_limit_exceeded").tentarDeNovo).toBe(false);
  });

  it("falha passageira oferece tentar de novo; estado final não", () => {
    expect(mensagemDeAtivacao("invite_open_failed").tentarDeNovo).toBe(true);
    expect(mensagemDeAtivacao("invite_lookup_failed").tentarDeNovo).toBe(true);
    // erro embrulhado pelo transporte: o código ainda é reconhecido
    expect(mensagemDeAtivacao("Error: invite_expired")).toEqual(
      mensagemDeAtivacao("invite_expired"),
    );
    // sessão vencida no meio: tentar de novo relê a sessão e leva ao login
    expect(mensagemDeAtivacao("forbidden_identity").tentarDeNovo).toBe(true);
    // negócio já reivindicado: caminho para a conta
    expect(mensagemDeAtivacao("already_claimed").irParaMinhaConta).toBe(true);
    // faltou o ramo: o convite não foi gasto
    expect(mensagemDeAtivacao("ramo_required").tentarDeNovo).toBe(true);
    expect(mensagemDeAtivacao("invite_inactive").tentarDeNovo).toBe(false);
    expect(mensagemDeAtivacao("invite_expired").tentarDeNovo).toBe(false);
    expect(mensagemDeAtivacao("already_claimed").tentarDeNovo).toBe(false);
  });

  it("código desconhecido, vazio, mensagem crua do banco ou nome do protótipo: texto genérico", () => {
    const generico = mensagemDeAtivacao(null);
    expect(generico.texto).toMatch(/não está disponível/);
    expect(mensagemDeAtivacao("")).toEqual(generico);
    expect(mensagemDeAtivacao('duplicate key value violates unique constraint "x"')).toEqual(
      generico,
    );
    expect(mensagemDeAtivacao("toString")).toEqual(generico);
    expect(mensagemDeAtivacao("__proto__")).toEqual(generico);
  });

  it("nenhum texto mostra o código em inglês", () => {
    for (const c of CODIGOS_DE_ATIVACAO) {
      expect(mensagemDeAtivacao(c).texto).not.toContain("_");
    }
  });
});
