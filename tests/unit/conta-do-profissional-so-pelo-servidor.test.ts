import { describe, expect, it } from "vitest";
import { MIGRACOES, atributosDaFuncao, blocosDaFuncao, migracao } from "../support/schema-brizu";

// 20261124003145: o gatilho zz_professionals_conta_so_pelo_servidor recusa mudar professionals.user_id como
// authenticated ou anon. Função SECURITY DEFINER roda como a dona dela e passa sem a checagem; função SECURITY
// INVOKER chamada pelo cliente continua barrada. Por isso a LISTA FECHADA abaixo: toda rotina vigente que grava
// user_id em professionals, com o atributo de segurança dela. Uma rotina nova (ou uma que mude de INVOKER para
// DEFINER) faz este teste falhar até alguém decidir, por escrito aqui, se ela pode passar pelo gatilho.

/**
 * Funções que, em ALGUMA versão criada nas migrações, gravam a conta do profissional. É o filtro barato: a
 * definição VIGENTE de cada uma é conferida depois, em escritoresVigentes (uma versão posterior pode ter parado
 * de gravar). O trecho lido vai só até o próximo CREATE FUNCTION, para não pegar o corpo da função seguinte.
 */
function candidatas(): string[] {
  const nomes = new Set<string>();
  const cria =
    /create\s+(?:or\s+replace\s+)?function\s+(?:"?([a-z_]+)"?\.)?"?([a-z_0-9]+)"?\s*\(/gi;
  for (const arquivo of MIGRACOES) {
    const texto = migracao(arquivo);
    if (!/professionals/i.test(texto)) continue;
    const achados = [...texto.matchAll(cria)];
    achados.forEach((m, k) => {
      const trecho = texto.slice(m.index, achados[k + 1]?.index ?? texto.length);
      if (gravaContaDoProfissional(trecho)) {
        nomes.add(`${(m[1] ?? "public").toLowerCase()}.${m[2].toLowerCase()}`);
      }
    });
  }
  return [...nomes].sort();
}

/** O corpo da função: entre $x$, ou entre aspas simples (AS '...'), ou, na falta dos dois, o bloco inteiro. */
function corpoDaFuncao(bloco: string): string {
  const cifrao = bloco.match(/(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1/);
  if (cifrao) return cifrao[2];
  const aspas = bloco.match(/\bas\s+'((?:[^']|'')*)'/i);
  if (aspas) return aspas[1].replace(/''/g, "'");
  return bloco;
}

/** Os comandos (até o ";") que começam em cada ocorrência do padrão. */
function comandos(corpo: string, padrao: RegExp): string[] {
  return [...corpo.matchAll(padrao)].map((m) => {
    const fim = corpo.indexOf(";", m.index);
    return corpo.slice(m.index, fim < 0 ? undefined : fim);
  });
}

/** Uma lista de SET (até WHERE, FROM ou RETURNING) atribui user_id? */
function setAtribuiConta(trecho: string): boolean {
  const lista = trecho.match(/\bset\b([\s\S]*?)(?:\bwhere\b|\bfrom\b|\breturning\b|$)/)?.[1] ?? "";
  if (/(?:^|[\s,.(])user_id\s*=/.test(lista)) return true;
  // atribuição por tupla: SET (name, user_id) = (...) ou = (SELECT ...)
  return [...lista.matchAll(/\(([^()]*)\)\s*=/g)].some((m) => /\buser_id\b/.test(m[1]));
}

const TABELA = String.raw`(?:only\s+)?(?:public\.)?professionals\b`;

/**
 * O corpo grava user_id em professionals? Conservador: INSERT sem lista de colunas (VALUES ou SELECT) conta
 * como gravação, MERGE que cita user_id também. Comentários (de linha e de bloco) e aspas duplas de identificador
 * saem antes; um "--" ou "/*" dentro de texto não é comentário.
 * SQL dinâmico (EXECUTE) que cita professionals e user_id também conta: o comando montado não é lido.
 */
export function gravaContaDoProfissional(bloco: string): boolean {
  const bruto = corpoDaFuncao(bloco)
    .replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("'") ? m : " "))
    .replace(/"/g, "")
    .toLowerCase();
  // literais viram '': um ";" (ou "user_id") dentro de texto não corta nem inventa comando
  const corpo = bruto.replace(/'(?:[^']|'')*'/g, "''");
  // SQL dinâmico (EXECUTE fora de texto) que cita professionals e user_id em qualquer lugar do corpo conta
  // como gravação: o detector não lê o comando montado, então pede a decisão por escrito na lista
  if (/\bexecute\b/.test(corpo) && /professionals/.test(bruto) && /\buser_id\b/.test(bruto)) {
    return true;
  }
  const inicioDoInsert = new RegExp(
    String.raw`^insert\s+into\s+${TABELA}(?:\s+as\s+\w+)?\s*\(([^)]*)\)`,
  );
  for (const c of comandos(corpo, new RegExp(String.raw`insert\s+into\s+${TABELA}`, "g"))) {
    const colunas = c.match(inicioDoInsert);
    // sem lista de colunas (VALUES ou SELECT direto): grava todas, user_id inclusive
    if (!colunas || /\bselect\b/.test(colunas[1])) return true;
    if (/\buser_id\b/.test(colunas[1])) return true;
    const conflito = c.match(/\bdo\s+update\b([\s\S]*)$/);
    if (conflito && setAtribuiConta(conflito[1])) return true;
  }
  for (const c of comandos(corpo, new RegExp(String.raw`update\s+${TABELA}`, "g"))) {
    if (setAtribuiConta(c)) return true;
  }
  for (const c of comandos(corpo, new RegExp(String.raw`merge\s+into\s+${TABELA}`, "g"))) {
    if (/\buser_id\b/.test(c)) return true;
  }
  return false;
}

/** Rotina vigente -> "definer" | "invoker", só das que gravam a conta do profissional. */
function escritoresVigentes(): Record<string, string> {
  const achados: Record<string, string> = {};
  for (const nome of candidatas()) {
    let blocos: string[];
    try {
      blocos = blocosDaFuncao(nome);
    } catch {
      continue; // apagada por uma migração posterior
    }
    for (const bloco of blocos) {
      if (gravaContaDoProfissional(bloco)) {
        achados[nome] = atributosDaFuncao(bloco).definer ? "definer" : "invoker";
      }
    }
  }
  return achados;
}

describe("a conta do profissional (professionals.user_id) só pelo servidor (20261124003145)", () => {
  it("lista fechada das rotinas que gravam professionals.user_id", { timeout: 60_000 }, () => {
    const esperado = Object.fromEntries(
      Object.entries(LISTA_FECHADA).map(([nome, e]) => [nome, e.seguranca]),
    );
    expect(escritoresVigentes()).toEqual(esperado);
  });

  // Coerência interna da lista: a classificação escrita bate com o atributo de segurança. As permissões que
  // sustentam cada "como é chamada" (ligar/revogar só para o servidor, save_professional_with_services sem
  // ninguém) são provadas no banco, em tests/sql/conta-do-profissional-so-pelo-servidor.sql.
  it("a classificação de cada rotina da lista bate com o atributo de segurança", () => {
    for (const [nome, e] of Object.entries(LISTA_FECHADA)) {
      if (e.seguranca === "invoker") expect(e.comoEChamada, nome).not.toBe("definer");
      else expect(e.comoEChamada, nome).toBe("definer");
    }
  });

  it("o detector pega INSERT com user_id e UPDATE ... SET user_id, e ignora o resto", () => {
    const f = (corpo: string) => `CREATE FUNCTION x() AS $$ ${corpo} $$;`;
    expect(
      gravaContaDoProfissional(
        f("INSERT INTO public.professionals (shop_id, user_id) VALUES (1, 2);"),
      ),
    ).toBe(true);
    expect(
      gravaContaDoProfissional(
        f("UPDATE professionals p SET name = 'a', user_id = NULL WHERE p.id = 1;"),
      ),
    ).toBe(true);
    expect(
      gravaContaDoProfissional(
        f("INSERT INTO public.professionals (shop_id, name) VALUES (1, 'a');"),
      ),
    ).toBe(false);
    expect(
      gravaContaDoProfissional(f("UPDATE public.professionals SET name = 'a' WHERE user_id = 2;")),
    ).toBe(false);
    expect(
      gravaContaDoProfissional(f("-- UPDATE public.professionals SET user_id = NULL;\nSELECT 1;")),
    ).toBe(false);
  });

  it("o detector pega também as formas que uma rotina nova poderia usar", () => {
    const f = (corpo: string) => `CREATE FUNCTION x() AS $$ ${corpo} $$;`;
    const grava = [
      "INSERT INTO public.professionals AS p (shop_id, user_id) VALUES (1, 2);",
      "INSERT INTO public.professionals VALUES (1, 2);",
      "INSERT INTO professionals SELECT * FROM outra;",
      'UPDATE "public"."professionals" SET "user_id" = NULL;',
      "INSERT INTO public.professionals (id, shop_id, name) VALUES (1, 2, 'a') ON CONFLICT (id) DO UPDATE SET user_id = 3;",
      "MERGE INTO public.professionals p USING x ON p.id = x.id WHEN MATCHED THEN UPDATE SET user_id = x.u;",
      "INSERT INTO public.professionals (id, shop_id, name) VALUES (1, 2, 'a') ON CONFLICT (id) DO UPDATE SET (name, user_id) = ('b', 3);",
      "UPDATE public.professionals p SET (name, user_id) = (SELECT 'b', 3) WHERE p.id = 1;",
      "UPDATE public.professionals SET name = 'x;y', user_id = NULL WHERE id = 1;",
      "EXECUTE format('UPDATE public.professionals SET user_id = %L WHERE id = %L', a, b);",
    ];
    for (const corpo of grava) expect(gravaContaDoProfissional(f(corpo)), corpo).toBe(true);
    // corpo entre aspas simples (AS '...'), com aspas dobradas dentro
    const comAspas = [
      "CREATE FUNCTION y() LANGUAGE sql AS ",
      "'UPDATE public.professionals SET user_id = NULL WHERE id = ''a''';",
    ].join("");
    expect(gravaContaDoProfissional(comAspas)).toBe(true);
    // ON CONFLICT que não toca user_id não é gravação da conta
    const semConta =
      "INSERT INTO public.professionals (id, shop_id, name) VALUES (1, 2, 'a') ON CONFLICT (id) DO UPDATE SET name = 'b';";
    expect(gravaContaDoProfissional(f(semConta))).toBe(false);
    // tupla sem user_id, com user_id só no filtro
    const tuplaSemConta =
      "UPDATE public.professionals SET (name, photo_url) = ('a', 'b') WHERE user_id = 2;";
    expect(gravaContaDoProfissional(f(tuplaSemConta))).toBe(false);
    // "user_id = ..." dentro de um texto não é gravação
    const textoComConta = "UPDATE public.professionals SET name = 'user_id = 1' WHERE id = 1;";
    expect(gravaContaDoProfissional(f(textoComConta))).toBe(false);
    // comentário de bloco não esconde a gravação, e gravação dentro dele não conta
    const comBloco =
      "UPDATE /* x */ public.professionals SET /* y; */ user_id = NULL WHERE id = 1;";
    expect(gravaContaDoProfissional(f(comBloco))).toBe(true);
    const soNoBloco = "/* UPDATE public.professionals SET user_id = NULL; */ SELECT 1;";
    expect(gravaContaDoProfissional(f(soNoBloco))).toBe(false);
    // SQL dinâmico em outra tabela não conta
    const dinamicoOutraTabela = "EXECUTE format('UPDATE public.clients SET name = %L', a);";
    expect(gravaContaDoProfissional(f(dinamicoOutraTabela))).toBe(false);
  });
});

// Cada entrada diz COMO a rotina é chamada, que é o que decide se ela passa pelo gatilho (decide pelo
// current_user): "definer" roda como a dona da função e passa sem checagem; "invoker como service_role" roda como
// o servidor e passa; "invoker como authenticated" é barrada, salvo a exceção escrita (o dono primário inserindo
// ficha ligada à própria conta) ou quando nunca muda a conta.
type Escritor = {
  seguranca: "definer" | "invoker";
  comoEChamada:
    | "definer"
    | "invoker como service_role"
    | "invoker como authenticated, com a exceção do dono primário"
    | "invoker como authenticated, nunca muda a conta";
  porque: string;
};
const LISTA_FECHADA: Record<string, Escritor> = {
  "private.detach_invalid_professional_after_membership_change": {
    seguranca: "definer",
    comoEChamada: "definer",
    porque: "gatilho de shop_members: quem sai da loja tem a conta solta das fichas (só põe NULL)",
  },
  "private.detach_invalid_professional_after_owner_change": {
    seguranca: "definer",
    comoEChamada: "definer",
    porque:
      "gatilho de shops: o dono antigo que não pertence mais à loja é solto das fichas (só põe NULL)",
  },
  "public.save_professional_with_services": {
    seguranca: "definer",
    comoEChamada: "definer",
    porque:
      "sem EXECUTE para ninguém desde a 20261124003145 e sem chamador; código morto, remoção em lote próprio",
  },
  "public.ligar_conta_ao_profissional": {
    seguranca: "invoker",
    comoEChamada: "invoker como service_role",
    porque: "o convite (20261124003120), só service_role executa",
  },
  "public.revogar_acesso_do_profissional": {
    seguranca: "invoker",
    comoEChamada: "invoker como service_role",
    porque: "a revogação (20261124003120), só service_role executa",
  },
  "public.brizu_assistente_equipe": {
    seguranca: "invoker",
    comoEChamada: "invoker como authenticated, com a exceção do dono primário",
    porque:
      "onboarding: com 'eu atendo' insere a ficha do dono com user_id = auth.uid(); os outros nomes entram com NULL",
  },
  "public.dz23_save_beauty_professional_profile": {
    seguranca: "invoker",
    comoEChamada: "invoker como authenticated, nunca muda a conta",
    porque: "insere a ficha com user_id NULL e o UPDATE não toca user_id",
  },
};
