import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  AVISO_CONTA_SO_LEITURA,
  AVISO_SEM_CONEXAO,
  AVISO_SEM_PERMISSAO,
  AVISO_SESSAO_VENCIDA,
  ERRO_PADRAO,
  mensagemDeErroParaTela,
} from "@/lib/comum/mensagem-de-erro";

describe("mensagemDeErroParaTela", () => {
  it("a trava dz23_write_gate vira o aviso do modo de leitura", () => {
    const erro = {
      code: "42501",
      message:
        'new row violates row-level security policy "dz23_write_gate" for table "barber_cancellation_policies"',
    };
    expect(mensagemDeErroParaTela(erro)).toBe(AVISO_CONTA_SO_LEITURA);
    expect(mensagemDeErroParaTela(new Error(erro.message), "outro")).toBe(AVISO_CONTA_SO_LEITURA);
  });

  it("os marcadores das RPCs de loja sem escrita também", () => {
    for (const m of [
      "shop_read_only",
      "shop_is_read_only",
      "plano_sem_escrita",
      "LOJA_SOMENTE_LEITURA",
    ]) {
      expect(mensagemDeErroParaTela(new Error(m))).toBe(AVISO_CONTA_SO_LEITURA);
    }
    expect(
      mensagemDeErroParaTela({ code: "P0001", message: "erro", details: "shop_read_only" }),
    ).toBe(AVISO_CONTA_SO_LEITURA);
  });

  it("o aviso do modo de leitura é o texto combinado", () => {
    expect(AVISO_CONTA_SO_LEITURA).toBe(
      "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.",
    );
  });

  it("sessão vencida, permissão e rede têm texto próprio", () => {
    expect(mensagemDeErroParaTela(new Error("Unauthorized: Invalid token"))).toBe(
      AVISO_SESSAO_VENCIDA,
    );
    expect(mensagemDeErroParaTela({ code: "PGRST301", message: "JWT expired" })).toBe(
      AVISO_SESSAO_VENCIDA,
    );
    expect(
      mensagemDeErroParaTela({
        code: "42501",
        message: 'new row violates row-level security policy for table "clients"',
      }),
    ).toBe(AVISO_SEM_PERMISSAO);
    expect(mensagemDeErroParaTela(new TypeError("Failed to fetch"))).toBe(AVISO_SEM_CONEXAO);
  });

  it("texto técnico do banco vira o padrão da tela", () => {
    const casos = [
      { code: "23505", message: 'duplicate key value violates unique constraint "x_key"' },
      { code: "23502", message: 'null value in column "name" violates not-null constraint' },
      { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" },
      new Error("Supabase configuration missing: SUPABASE_URL"),
      new Error("internal_error"),
      new Error("Something went wrong with the request"),
      "[object Object]",
    ];
    for (const c of casos)
      expect(mensagemDeErroParaTela(c, "Não deu para salvar.")).toBe("Não deu para salvar.");
  });

  it("conta travada pela recuperação ou pela espera sem o aplicativo diz como sair", () => {
    expect(mensagemDeErroParaTela({ code: "42501", message: "resgate_em_andamento" })).toMatch(
      /recuperação de conta em andamento/,
    );
    expect(
      mensagemDeErroParaTela({ code: "42501", message: "saida_do_fator_em_andamento" }),
    ).toMatch(/sem o aplicativo autenticador.*cancele/);
  });

  it("sem texto, devolve o padrão", () => {
    expect(mensagemDeErroParaTela(null)).toBe(ERRO_PADRAO);
    expect(mensagemDeErroParaTela(undefined, "x")).toBe("x");
    expect(mensagemDeErroParaTela(new Error(""), "x")).toBe("x");
    expect(mensagemDeErroParaTela(42, "x")).toBe("x");
  });

  it("mensagem do próprio Brizu, em português, passa como está", () => {
    expect(mensagemDeErroParaTela(new Error("Esse horário acabou de ser ocupado."))).toBe(
      "Esse horário acabou de ser ocupado.",
    );
    expect(
      mensagemDeErroParaTela(
        "Não foi possível ler a política de cancelamento deste estabelecimento.",
      ),
    ).toBe("Não foi possível ler a política de cancelamento deste estabelecimento.");
  });

  it("erro do Supabase Auth com código conhecido usa a frase de autenticação", () => {
    expect(
      mensagemDeErroParaTela({ code: "weak_password", message: "Password should be at least 6" }),
    ).toBe("Senha fraca ou já vazada em outros sites. Use outra, maior, com letras e números.");
    expect(
      mensagemDeErroParaTela(
        {
          code: "same_password",
          message: "New password should be different from the old password.",
        },
        "Não foi possível trocar a senha.",
      ),
    ).toBe("A senha nova precisa ser diferente da atual.");
    expect(
      mensagemDeErroParaTela(
        { code: "codigo_desconhecido", message: "Something went wrong with the password." },
        "Não foi possível trocar a senha.",
      ),
    ).toBe("Não foi possível trocar a senha.");
  });

  it("o código do erro também conta como marcador do modo de leitura", () => {
    expect(mensagemDeErroParaTela({ code: "shop_read_only", message: "Ação não permitida" })).toBe(
      AVISO_CONTA_SO_LEITURA,
    );
    expect(mensagemDeErroParaTela(new Error("loja_somente_leitura"))).toBe(AVISO_CONTA_SO_LEITURA);
  });

  it("inglês sem palavra técnica também vira o padrão", () => {
    for (const m of ["Too many requests", "Rate limit exceeded", "Service unavailable"]) {
      expect(mensagemDeErroParaTela(new Error(m), "Tente de novo.")).toBe("Tente de novo.");
    }
  });

  it("banco respondendo em português não vaza nome de tabela", () => {
    expect(
      mensagemDeErroParaTela({
        code: "42501",
        message: 'novo registro viola a política de segurança de linha para a tabela "clients"',
      }),
    ).toBe(AVISO_SEM_PERMISSAO);
    expect(
      mensagemDeErroParaTela(
        new Error('novo registro viola a política de segurança de linha para a tabela "clients"'),
      ),
    ).toBe(AVISO_SEM_PERMISSAO);
    expect(
      mensagemDeErroParaTela(
        new Error('duplicar valor da chave viola a restrição de unicidade "x_key"'),
        "Já existe.",
      ),
    ).toBe("Já existe.");
  });

  it("sessão pelo código e texto técnico do banco em português", () => {
    expect(mensagemDeErroParaTela({ code: "nao_autenticado", message: "" })).toBe(
      AVISO_SESSAO_VENCIDA,
    );
    expect(
      mensagemDeErroParaTela(
        new Error("valor muito longo para tipo character varying(120)"),
        "Texto grande demais.",
      ),
    ).toBe("Texto grande demais.");
  });

  it("palavra curta ou domínio não faz inglês passar por português", () => {
    expect(mensagemDeErroParaTela("request to https://api.stripe.com/v1 failed", "x")).toBe("x");
    expect(mensagemDeErroParaTela(new Error("e is not defined"), "x")).toBe("x");
    expect(mensagemDeErroParaTela(new Error("Resgate bloqueado"), "x")).toBe("Resgate bloqueado");
    expect(mensagemDeErroParaTela(new Error("Pagamento recusado"), "x")).toBe("Pagamento recusado");
  });

  it("inglês fora do vocabulário antigo, forbidden e SEM_SESSAO", () => {
    expect(mensagemDeErroParaTela(new Error("Token has expired"), "x")).toBe("x");
    expect(mensagemDeErroParaTela(new Error("forbidden: not a member of this shop"))).toBe(
      AVISO_SEM_PERMISSAO,
    );
    expect(mensagemDeErroParaTela({ code: "SEM_SESSAO", message: "" })).toBe(AVISO_SESSAO_VENCIDA);
    expect(mensagemDeErroParaTela(new Error("tempo esgotado"), "x")).toBe("tempo esgotado");
  });

  it("para o cliente da loja, a recusa do modo de leitura não fala de plano", () => {
    expect(
      mensagemDeErroParaTela(new Error("LOJA_SOMENTE_LEITURA"), undefined, { publico: true }),
    ).toBe(
      "O estabelecimento não está aceitando agendamentos nem alterações pelo site agora. Fale com o estabelecimento.",
    );
    expect(mensagemDeErroParaTela(new Error("deadlock detected"), "x")).toBe("x");
    expect(mensagemDeErroParaTela(new Error("ECONNREFUSED"), "x")).toBe("x");
  });

  it("horário com abertura igual ao fechamento (F20): a frase clara, venha do CHECK ou da RPC", () => {
    const frase = "A abertura e o fechamento não podem ser o mesmo horário.";
    // o CHECK do banco numa linha antiga que segue inválida (PostgREST 23514)
    expect(
      mensagemDeErroParaTela({
        code: "23514",
        message:
          'new row for relation "business_hours" violates check constraint "business_hours_duracao_check"',
      }),
    ).toContain(frase);
    // a recusa da salvar_expediente_cas (BH422)
    expect(
      mensagemDeErroParaTela({ code: "BH422", message: "expediente_duracao_zero:5,6" }),
    ).toContain(frase);
    // outro CHECK qualquer continua indo para o padrão
    expect(
      mensagemDeErroParaTela(
        { code: "23514", message: 'violates check constraint "outra_check"' },
        "padrão",
      ),
    ).toBe("padrão");
  });
});

it("a tela de Comissões aberta desde antes da 003555 mostra a frase do banco, que manda recarregar", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124003555_brizu_pagar_comissao_vira_despesa.sql",
    "utf8",
  );
  const frases = [...sql.matchAll(/RAISE EXCEPTION '([^']*Recarregue[^']*)'/g)].map((m) => m[1]);
  expect(frases).toHaveLength(2);
  for (const message of frases) {
    expect(
      mensagemDeErroParaTela({ code: "P0001", message }, "Não foi possível pagar as comissões."),
    ).toBe(message);
  }
});
