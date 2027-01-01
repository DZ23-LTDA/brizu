import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ESCOPO_DE_CONTATOS,
  situacaoDosContatos,
  type LinhaDoToken,
} from "@/lib/clientes/google-contatos-situacao";

const tok = (state: string | null, scope: string | null, temRenovacao = true): LinhaDoToken => ({
  state,
  scope,
  temRenovacao,
});
const COM_CONTATOS = `openid email https://www.googleapis.com/auth/calendar.events ${ESCOPO_DE_CONTATOS}`;
const SO_AGENDA = "openid email https://www.googleapis.com/auth/calendar.events";

describe("situação dos Contatos do Google", () => {
  it("o escopo é o MESMO que o servidor exige para gravar contatos", () => {
    const fonte = readFileSync("src/lib/quest/google-calendar-api.server.ts", "utf8");
    expect(fonte).toContain(`GOOGLE_CONTACTS_SCOPE = "${ESCOPO_DE_CONTATOS}"`);
  });

  it("sem profissional ligado ao dono: sem onde conectar", () => {
    expect(situacaoDosContatos(0, [])).toBe("sem_profissional");
    expect(situacaoDosContatos(0, [tok("CONNECTED", COM_CONTATOS)])).toBe("sem_profissional");
  });

  it("profissional sem token: não conectado", () => {
    expect(situacaoDosContatos(1, [])).toBe("nao_conectado");
    expect(situacaoDosContatos(1, [tok("NOT_CONNECTED", null)])).toBe("nao_conectado");
    expect(situacaoDosContatos(1, [tok("DISCONNECTED", null)])).toBe("nao_conectado");
    // linha sem estado não é "nunca conectou": é uma linha que não sabemos ler
    expect(situacaoDosContatos(1, [tok(null, null)])).toBe("indeterminado");
  });

  it("conectado com renovação e com a permissão de Contatos: ativo", () => {
    expect(situacaoDosContatos(1, [tok("CONNECTED", COM_CONTATOS)])).toBe("ativo");
  });

  it("SYNCING e estado desconhecido NÃO afirmam nada (a sincronização só envia com CONNECTED)", () => {
    expect(situacaoDosContatos(1, [tok("SYNCING", COM_CONTATOS)])).toBe("indeterminado");
    expect(situacaoDosContatos(1, [tok("ESTADO_NOVO", COM_CONTATOS)])).toBe("indeterminado");
    // indeterminado vence "não conectado" (há uma linha que não sabemos ler) e perde para o que se sabe
    expect(situacaoDosContatos(2, [tok("DISCONNECTED", null), tok("SYNCING", null)])).toBe(
      "indeterminado",
    );
    expect(situacaoDosContatos(2, [tok("SYNCING", null), tok("TOKEN_EXPIRED", null)])).toBe(
      "reconectar",
    );
  });

  it("conectado só com a agenda: falta a permissão de Contatos", () => {
    expect(situacaoDosContatos(1, [tok("CONNECTED", SO_AGENDA)])).toBe("sem_permissao");
    expect(situacaoDosContatos(1, [tok("CONNECTED", null)])).toBe("sem_permissao");
    // o escopo só de leitura não serve para gravar (o servidor exige o exato)
    expect(
      situacaoDosContatos(1, [
        tok("CONNECTED", "https://www.googleapis.com/auth/contacts.readonly"),
      ]),
    ).toBe("sem_permissao");
  });

  it("vencida, revogada ou sem renovação: reconectar", () => {
    expect(situacaoDosContatos(1, [tok("TOKEN_EXPIRED", COM_CONTATOS)])).toBe("reconectar");
    expect(situacaoDosContatos(1, [tok("ERROR", COM_CONTATOS)])).toBe("reconectar");
    expect(situacaoDosContatos(1, [tok("ATTENTION_REQUIRED", COM_CONTATOS)])).toBe("reconectar");
    expect(situacaoDosContatos(1, [tok("CONNECTED", COM_CONTATOS, false)])).toBe("reconectar");
  });

  it("com mais de um token, vale a melhor situação", () => {
    expect(
      situacaoDosContatos(2, [tok("TOKEN_EXPIRED", COM_CONTATOS), tok("CONNECTED", COM_CONTATOS)]),
    ).toBe("ativo");
    expect(
      situacaoDosContatos(2, [tok("TOKEN_EXPIRED", COM_CONTATOS), tok("CONNECTED", SO_AGENDA)]),
    ).toBe("sem_permissao");
    expect(situacaoDosContatos(2, [tok("DISCONNECTED", null), tok("ERROR", null)])).toBe(
      "reconectar",
    );
  });
});
