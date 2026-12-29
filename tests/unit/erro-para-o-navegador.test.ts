import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServerFn } from "@tanstack/react-start";
import { notFound, redirect } from "@tanstack/react-router";
import { defaultSerovalPlugins } from "@tanstack/router-core/ssr/client";
import { runWithStartContext } from "@tanstack/start-storage-context";
import { toCrossJSONAsync } from "seroval";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { motivoRecusaConversa } from "@/components/admin/atendimento/motivo-handoff";
import { ERRO_PADRAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { TOKEN_RECUSADO } from "@/lib/conta/erro-de-sessao";
import { erroParaONavegador, semDadoPessoal } from "@/lib/infra/erro-para-o-navegador";
import { startInstance } from "@/start";

const FONE = "11987654321";
const EMAIL = "ana.silva@exemplo.com.br";
/** Como o PostgREST devolve a unicidade violada: objeto simples, com o valor em details. */
const doBanco = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "clients_shop_fone_nacional_uniq"',
  details: `Key (phone)=(${FONE}) already exists.`,
  hint: `veja ${EMAIL}`,
};

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => log.mockRestore());
const registrado = () => log.mock.calls.flat().join("\n");

/** Uma server function que lança `erro`, com os middlewares de src/start.ts: o que sai pela rede. */
async function pelaRede(
  erro: unknown,
  validar: (d: unknown) => unknown = (d) => d,
  semLimpeza = false,
): Promise<{ erro: unknown; corpo: string }> {
  const fn = createServerFn({ method: "POST" }).validator(validar) as unknown as {
    handler: (
      chamada: object,
      servidor: () => Promise<never>,
    ) => { __executeServer: (o: object) => Promise<{ error: unknown }> };
  };
  const chamada = Object.assign(() => {}, { serverFnMeta: { id: "prova" } });
  const { __executeServer } = fn.handler(chamada, async () => {
    throw erro;
  });
  const opcoes = await startInstance.getOptions();
  const startOptions = semLimpeza
    ? { ...opcoes, functionMiddleware: opcoes.functionMiddleware?.slice(1) }
    : opcoes;
  const r = await runWithStartContext(
    {
      startOptions,
      contextAfterGlobalMiddlewares: {},
      executedRequestMiddlewares: new Set(),
      request: new Request("http://localhost/_serverFn/prova"),
    } as never,
    () => __executeServer({ data: undefined, method: "POST", context: {} }),
  );
  if (r.error instanceof Response) return { erro: r.error, corpo: "" };
  const corpo = await toCrossJSONAsync(r.error, {
    refs: new Map(),
    plugins: defaultSerovalPlugins as never,
  });
  return { erro: r.error, corpo: JSON.stringify(corpo) };
}

describe("erro de server function na resposta de rede", () => {
  const DO_BANCO: Array<[string, unknown]> = [
    ["o objeto do Supabase", doBanco],
    ["o mesmo como Error", Object.assign(new Error(doBanco.message), doBanco)],
    ["o detalhe dentro da mensagem", new Error(`falha ao gravar: ${doBanco.details}`)],
    ["o detalhe em português", new Error(`Não foi possível gravar: Key (email)=(${EMAIL})`)],
    ["texto solto", `Key (phone)=(${FONE})`],
  ];
  const SEGREDOS = [FONE, EMAIL, "Key (", "clients_shop", "duplicate"];

  it("a prova usa os plugins que o servidor usa", () => {
    expect(defaultSerovalPlugins.map((p) => p.tag)).toEqual([
      "$TSR/Error",
      "tss/RawStream",
      "seroval/plugins/web/ReadableStream",
    ]);
  });

  // contraprova: com os mesmos plugins e sem o primeiro middleware, o dado sai
  it.each(DO_BANCO)("%s chegaria, sem a limpeza", async (_caso, erro) => {
    const { corpo } = await pelaRede(erro, undefined, true);
    expect(SEGREDOS.some((segredo) => corpo.includes(segredo))).toBe(true);
  });

  it.each(DO_BANCO)("%s não chega ao navegador", async (_caso, erro) => {
    const { corpo } = await pelaRede(erro);
    expect(corpo).not.toBe("");
    for (const segredo of SEGREDOS) expect(corpo).not.toContain(segredo);
    expect(corpo).toContain(ERRO_PADRAO);
  });

  it("o original fica no log do servidor, sem o dado da pessoa", async () => {
    await pelaRede(doBanco);
    expect(registrado()).toContain("clients_shop_fone_nacional_uniq");
    // o middleware esconde o valor e o registrador, que limpa de novo, escreve a marca dele
    expect(registrado()).toContain("Key (phone)=([valor])");
    expect(registrado()).not.toContain(FONE);
    expect(registrado()).not.toContain(EMAIL);
  });

  it("redirect e notFound seguem como o roteador espera", async () => {
    const ida = redirect({ to: "/login" });
    expect((await pelaRede(ida)).erro).toBe(ida);
    const nada = notFound();
    expect((await pelaRede(nada)).erro).toBe(nada);
    const resposta = new Response("espere", { status: 429 });
    expect((await pelaRede(resposta)).erro).toBe(resposta);
  });

  it.each([
    ["telefone numa frase em português", new Error(`O cliente ${FONE} não pode concluir.`)],
    ["telefone formatado", new Error("O cliente (11) 98765-4321 não pode concluir.")],
    ["e-mail numa frase nossa", new Error(`Não foi possível avisar ${EMAIL}.`)],
    [
      "mensagem boa com detalhe sujo",
      Object.assign(new Error("Informe o nome."), doBanco, { message: "Informe o nome." }),
    ],
    ["dado no campo do código", { message: "Informe o nome.", code: EMAIL }],
    ["código com jeito de telefone", { message: "Informe o nome.", code: FONE }],
    ["nome de índice sozinho", new Error("clients_shop_fone_nacional_uniq")],
  ])("%s também não chega", async (_caso, erro) => {
    const { corpo } = await pelaRede(erro);
    expect(corpo).not.toBe("");
    expect(corpo).not.toMatch(/98765|ana\.silva|Key \(|clients_shop/);
  });

  it("entrada recusada pela validação passa pelo mesmo filtro", async () => {
    const { corpo } = await pelaRede(null, () => {
      throw new Error(`valor recebido: ${EMAIL}`);
    });
    expect(corpo).toContain(ERRO_PADRAO);
    expect(corpo).not.toContain(EMAIL);
  });

  it("o código do banco segue, para a tela que decide por ele", async () => {
    expect((await pelaRede(doBanco)).erro).toEqual({ message: ERRO_PADRAO, code: "23505" });
  });
});

describe("o que a tela lê continua chegando", () => {
  it.each([
    TOKEN_RECUSADO,
    "Unauthorized: No authorization header provided",
    "Unavailable: auth service",
    "forbidden",
    "forbidden: only shop owners, admins or managers can manage campaigns",
    "rate_limited:30",
    "JA_RECORRENTE",
    "comissoes_mudaram",
    "campaign_not_found_or_forbidden",
    "Saldo insuficiente: 5 pts, necessário 10",
    "Muitas tentativas. Aguarde um instante.",
    "Já existe horário em 26/12/2026 às 14:30.",
    "O valor vai de R$ 1.000,00 a R$ 25.000,00 e não pode passar disso.",
  ])("%s", (mensagem) => {
    expect(erroParaONavegador(new Error(mensagem))).toMatchObject({ message: mensagem });
    expect(log).not.toHaveBeenCalled();
  });

  it("assumir e devolver conversa: cada recusa do banco ainda vira o motivo dela", () => {
    for (const recusa of [
      "conversation already assigned",
      "conversation is assigned to another user",
      "conversation is closed",
      "conversation not found",
      "not authenticated",
      "forbidden",
    ]) {
      const limpo = erroParaONavegador({ code: "P0001", message: recusa, details: null });
      expect(motivoRecusaConversa(limpo, "padrão").mensagem, recusa).not.toBe("padrão");
    }
  });

  it("loja em modo de leitura: a tela ainda escolhe a frase da equipe ou a do cliente", () => {
    const limpo = erroParaONavegador({
      code: "42501",
      message:
        'new row violates row-level security policy "dz23_write_gate_insert" for table "clients"',
    });
    expect(JSON.stringify(limpo)).not.toMatch(/policy|clients/);
    expect(mensagemDeErroParaTela(limpo)).toMatch(/regularizado pela dona/);
    expect(mensagemDeErroParaTela(limpo, undefined, { publico: true })).toMatch(
      /Fale com o estabelecimento/,
    );
  });

  it("loja em modo de leitura marcada só no detalhe não vira falta de permissão", () => {
    const limpo = erroParaONavegador({
      code: "42501",
      message: "forbidden",
      details: "dz23_write_gate_insert",
    });
    expect(mensagemDeErroParaTela(limpo)).toMatch(/regularizado pela dona/);
  });

  it("a tela com frase própria continua com ela, em vez da frase geral do servidor", () => {
    const limpo = erroParaONavegador(doBanco);
    expect(mensagemDeErroParaTela(limpo, "Não foi possível salvar o cliente.")).toBe(
      "Não foi possível salvar o cliente.",
    );
  });

  it("validação da entrada: vai a frase do campo, não a lista em JSON", () => {
    const zod = (message: string) => new Error(JSON.stringify([{ code: "custom", message }]));
    expect(erroParaONavegador(zod("Informe o nome da loja."))).toMatchObject({
      message: "Informe o nome da loja.",
    });
    expect(erroParaONavegador(zod("Too small: expected string"))).toMatchObject({
      message: ERRO_PADRAO,
    });
  });

  // frase nova escrita para pessoas e que o filtro não reconhece: aparece aqui, não na tela de alguém
  it("toda frase completa lançada em src/lib passa pelo filtro", () => {
    const frases = new Set<string>();
    const ler = (pasta: string) => {
      for (const e of readdirSync(pasta, { withFileTypes: true })) {
        const caminho = join(pasta, e.name);
        if (e.isDirectory()) ler(caminho);
        else if (/\.tsx?$/.test(e.name)) {
          const fonte = ts.createSourceFile(
            e.name,
            readFileSync(caminho, "utf8"),
            ts.ScriptTarget.Latest,
            true,
          );
          const visitar = (no: ts.Node): void => {
            const texto = ts.isNewExpression(no) && no.arguments?.[0];
            if (texto && ts.isStringLiteralLike(texto) && /^[A-ZÀ-Ú].* .*[.!?]$/.test(texto.text))
              if (/Error$|MensagemPronta$/.test((no as ts.NewExpression).expression.getText()))
                frases.add(texto.text);
            ts.forEachChild(no, visitar);
          };
          visitar(fonte);
        }
      }
    };
    ler(join(__dirname, "../../src/lib"));
    expect(frases.size).toBeGreaterThan(100);
    const trocadas = [...frases].filter(
      (f) => (erroParaONavegador(new Error(f)) as Error).message !== f,
    );
    // configuração do servidor que falta: quem usa a tela não tem o que fazer com o nome dela
    expect(trocadas.filter((f) => !/EVOLUTION_API_/.test(f))).toEqual([]);
  }, 60_000);
});

describe("erro devolvido no resultado, em vez de lançado", () => {
  const CAMPO = /^(error|erro|message|mensagem|detail|details|detalhe|motivo|reason)$/;
  const FILTRO = /mensagemParaONavegador|semDadoPessoal/;

  /** Campos de erro, num objeto devolvido, com o texto do erro sem passar pelo filtro. */
  function crus(nome: string, codigo: string): string[] {
    const achados: string[] = [];
    const fonte = ts.createSourceFile(nome, codigo, ts.ScriptTarget.Latest, true);
    // const msg = err instanceof Error ? err.message : String(err)
    const guardados = new Set<string>();
    const colher = (no: ts.Node): void => {
      if (ts.isVariableDeclaration(no) && no.initializer && ts.isIdentifier(no.name)) {
        const valor = no.initializer.getText();
        if (/\b(e|\w*err\w*|\w*Error)\)?\??\.message\b/i.test(valor) && !valor.includes("=>"))
          if (!FILTRO.test(valor)) guardados.add(no.name.text);
      }
      ts.forEachChild(no, colher);
    };
    colher(fonte);
    const devolvido = (no: ts.Node): boolean => {
      for (
        let pai = no.parent;
        pai && !ts.isFunctionLike(pai) && !ts.isCallExpression(pai);
        pai = pai.parent
      )
        if (ts.isReturnStatement(pai)) return true;
      return false;
    };
    const visitar = (no: ts.Node): void => {
      if (ts.isShorthandPropertyAssignment(no) && /^erro?r?$/.test(no.name.text) && devolvido(no))
        achados.push(`${nome}: ${no.getText()}`);
      if (ts.isPropertyAssignment(no) && CAMPO.test(no.name.getText()) && devolvido(no)) {
        const valor = no.initializer.getText();
        const cru = /\.message\b|^String\(|\bresult\.error\b/.test(valor) || guardados.has(valor);
        if (cru && !FILTRO.test(valor)) achados.push(`${nome}: ${no.getText()}`);
      }
      ts.forEachChild(no, visitar);
    };
    visitar(fonte);
    return achados;
  }

  it("nenhuma server function devolve o texto cru do erro", () => {
    const achados: string[] = [];
    let lidos = 0;
    const ler = (pasta: string) => {
      for (const e of readdirSync(pasta, { withFileTypes: true })) {
        const caminho = join(pasta, e.name);
        if (e.isDirectory()) ler(caminho);
        else if (/\.tsx?$/.test(e.name)) {
          const codigo = readFileSync(caminho, "utf8");
          if (!codigo.includes("createServerFn(")) continue;
          lidos++;
          achados.push(...crus(e.name, codigo));
        }
      }
    };
    ler(join(__dirname, "../../src"));
    expect(lidos).toBeGreaterThan(50);
    expect(achados).toEqual([]);
  }, 60_000);

  it.each([
    "return { ok: false as const, error: (e as Error).message };",
    "return { error: error.message } as const;",
    'return { ok: false, error: error?.message ?? "Falha" };',
    "return { error: String(e) };",
    "return { ok: false, error: result.error };",
    "return { data, error };",
    "const msg = err instanceof Error ? err.message : String(err); return { error: msg };",
  ])("a busca reconhece: %s", (corpo) => {
    expect(crus("x.ts", `function f() { ${corpo} }`)).toHaveLength(1);
  });

  it("e aceita o que passou pelo filtro", () => {
    const certo = "function f() { return { error: mensagemParaONavegador(e), message: 'ok' }; }";
    expect(crus("x.ts", certo)).toEqual([]);
  });
});

describe("máscara do log", () => {
  it.each([
    [
      `Key (shop_id, phone)=(abc, ${FONE}) already exists.`,
      "Key (shop_id, phone)=(•••) already exists.",
    ],
    ["fone +55 (11) 98765-4321 recusado", "fone +••• recusado"],
    [`para ${EMAIL}: recusado`, "para •••@•••: recusado"],
    ["Key (rua)=(Rua A (fundos) Bloco B) already exists.", "Key (rua)=(•••) already exists."],
    [`Key (phone)=(${FONE}`, "Key (phone)=(•••)"],
    ["chave sk_test_abc123 e Bearer abc.def recusados", "chave ••• e ••• recusados"],
    ["chave sb_secret_abc-DEF_123 recusada", "chave ••• recusada"],
    [`${"x ".repeat(495)}${EMAIL}`, `${"x ".repeat(495)}•••@•••`],
    ["código 42501, tentativa 3", "código 42501, tentativa 3"],
    // o corte do texto pode deixar a aspa aberta
    [
      'invalid input syntax for type json: "Maria Souza',
      'invalid input syntax for type json: "•••"',
    ],
    // onde o banco repete o que a pessoa escreveu
    ["Failing row contains (7f1c, Maria (Lia) Souza, null).", "Failing row contains (•••)"],
    [
      'invalid input syntax for type uuid: "Maria "Lia" Souza"',
      'invalid input syntax for type uuid: "•••"',
    ],
    [
      'invalid input value for enum appointment_status: "Maria Souza"',
      'invalid input value for enum appointment_status: "•••"',
    ],
    [
      'value "Maria" is out of range for type integer',
      'value "•••" is out of range for type integer',
    ],
    ['Token "Maria" is invalid.', 'Token "•••" is invalid.'],
    [`Unexpected token 'M', "Maria Souza" is not valid JSON`, `Unexpected token 'M', "•••"`],
    [
      'value "Maria "Lia" Souza" is out of range for type integer',
      'value "•••" is out of range for type integer',
    ],
    [
      'invalid input value for enum "public"."situação-cadastro": "Maria Souza"',
      'invalid input value for enum "public"."situação-cadastro": "•••"',
    ],
    // nome de tabela, coluna e regra fica: é o que explica o erro
    [
      'null value in column "name" of relation "clients" violates not-null constraint',
      'null value in column "name" of relation "clients" violates not-null constraint',
    ],
  ])("%s", (texto, esperado) => {
    expect(semDadoPessoal(texto)).toBe(esperado);
  });
});
