import { describe, expect, it } from "vitest";

import {
  AVISO_MODO_DE_LEITURA,
  AVISO_SESSAO_EXPIRADA,
  AVISO_SO_O_DONO,
  mensagemDoAssistente,
  textoDoErroDoAssistente,
} from "@/lib/loja/configurar-loja.functions";

// /configurar (PLANO-BRIZU 2.3, conferência na tela em 2026-12-08): loja sem
// escrita (teste encerrado ou assinatura inativa) era barrada pela RLS com 42501
// e a tela dizia "Só o dono do estabelecimento pode usar o assistente." — a dona ficava
// presa no passo 2 sem saber por quê. Respostas reais do banco local.

const PADRAO = "Não foi possível criar os serviços. Tente de novo.";

describe("mensagemDoAssistente", () => {
  it("RLS da trava de escrita (dz23_write_gate, 42501): modo de leitura, não 'só o dono'", () => {
    expect(
      mensagemDoAssistente(
        {
          code: "42501",
          message:
            'new row violates row-level security policy "dz23_write_gate" for table "services"',
        },
        PADRAO,
      ),
    ).toBe(AVISO_MODO_DE_LEITURA);
  });

  it("plano_sem_escrita (P0001) da RPC da equipe: modo de leitura, não 'tente de novo'", () => {
    expect(mensagemDoAssistente({ code: "P0001", message: "plano_sem_escrita" }, PADRAO)).toBe(
      AVISO_MODO_DE_LEITURA,
    );
  });

  it("sem sessão (nao_autenticado, 42501): pede para entrar de novo", () => {
    expect(mensagemDoAssistente({ code: "42501", message: "nao_autenticado" }, PADRAO)).toBe(
      AVISO_SESSAO_EXPIRADA,
    );
  });

  it("não é o dono (so_o_dono, 42501): mensagem do dono", () => {
    expect(mensagemDoAssistente({ code: "42501", message: "so_o_dono" }, PADRAO)).toBe(
      AVISO_SO_O_DONO,
    );
  });

  it("equipe sem vínculo agendável: explica o que conferir", () => {
    expect(
      mensagemDoAssistente({ code: "P0001", message: "equipe_sem_servico_agendavel" }, PADRAO),
    ).toMatch(/Ninguém ficou ligado aos serviços/);
  });

  it("qualquer outro erro: a mensagem padrão do passo", () => {
    expect(mensagemDoAssistente({ code: "57014", message: "canceling statement" }, PADRAO)).toBe(
      PADRAO,
    );
    expect(mensagemDoAssistente({}, PADRAO)).toBe(PADRAO);
  });

  it("mensagem do banco em português: casa pelo nome da trava, não pela prosa", () => {
    expect(
      mensagemDoAssistente(
        {
          code: "42501",
          message: 'a nova linha viola a política de segurança em nível de linha "dz23_write_gate"',
        },
        PADRAO,
      ),
    ).toBe(AVISO_MODO_DE_LEITURA);
  });

  it("outra recusa da RLS (não a trava de escrita): nem 'modo de leitura' nem 'só o dono'", () => {
    expect(
      mensagemDoAssistente(
        {
          code: "42501",
          message: 'new row violates row-level security policy "services_owner_insert"',
        },
        PADRAO,
      ),
    ).toBe(PADRAO);
  });

  it("sessão vem antes do modo de leitura (sem login a trava também recusa)", () => {
    expect(
      mensagemDoAssistente({ code: "42501", message: "nao_autenticado dz23_write_gate" }, PADRAO),
    ).toBe(AVISO_SESSAO_EXPIRADA);
    expect(mensagemDoAssistente({ code: "PGRST301", message: "JWT expired" }, PADRAO)).toBe(
      AVISO_SESSAO_EXPIRADA,
    );
  });

  it("permissão de função ou tabela faltando (42501): mensagem do passo, não 'só o dono'", () => {
    expect(
      mensagemDoAssistente(
        { code: "42501", message: "permission denied for function brizu_assistente_servicos" },
        PADRAO,
      ),
    ).toBe(PADRAO);
  });
});

describe("textoDoErroDoAssistente", () => {
  it("token vencido recusado pelo middleware (Unauthorized): pede para entrar de novo", () => {
    expect(textoDoErroDoAssistente(new Error("Unauthorized: Invalid token"))).toBe(
      AVISO_SESSAO_EXPIRADA,
    );
    expect(
      textoDoErroDoAssistente(new Error("Unauthorized: No authorization header provided")),
    ).toBe(AVISO_SESSAO_EXPIRADA);
  });

  it("erro já traduzido pela função: passa como veio", () => {
    expect(textoDoErroDoAssistente(new Error(AVISO_MODO_DE_LEITURA))).toBe(AVISO_MODO_DE_LEITURA);
  });

  it("erro como objeto simples (resposta serializada): lê a mensagem", () => {
    expect(textoDoErroDoAssistente({ message: AVISO_MODO_DE_LEITURA })).toBe(AVISO_MODO_DE_LEITURA);
  });

  it("erro sem texto: mensagem genérica em português", () => {
    expect(textoDoErroDoAssistente(new Error(""))).toBe(
      "Não foi possível concluir. Tente de novo.",
    );
  });
});
