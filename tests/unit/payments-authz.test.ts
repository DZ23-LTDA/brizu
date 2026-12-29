import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { origemDoSite } from "@/lib/config/publico";
import { assertDonaDaLoja } from "@/lib/conta/auth-api.server";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

/**
 * A RLS de `customer_payments` e `tenant_payment_accounts` é owner-only desde a
 * quest252. Estas rotas leem por service_role, que IGNORA RLS — então a
 * autorização da rota é a única que sobra. Enquanto era `assertShopMember`, um
 * profissional lia o livro de recebimentos inteiro e chegava a CRIAR a
 * connected account Stripe da loja. (A subconta Woovi saiu dos recebimentos em
 * 2026-11-27, junto com a rota dela.)
 */
const OWNER_ONLY_PAYMENT_ROUTES = [
  "src/routes/api/shops/$shopId/payments/index.ts",
  "src/routes/api/shops/$shopId/payments/settings.ts",
  "src/routes/api/shops/$shopId/payments/stripe/onboarding.ts",
  "src/routes/api/payments/$paymentId.ts",
];
/** Devolver é da dona ou da sócia (assertDonaDaLoja; decisão da dona, 25/12); nunca por membresia. */
const ROTA_DE_ESTORNO = "src/routes/api/payments/$paymentId/refund.ts";

describe("PAYMENTS_AUTHZ — recebimentos são OWNER-only", () => {
  it("nenhuma rota de recebimento autoriza por membresia", () => {
    for (const route of OWNER_ONLY_PAYMENT_ROUTES) {
      const src = read(route);
      expect(src, `${route} deveria exigir dono`).toMatch(/assertShopOwner/);
      expect(src, `${route} não pode autorizar por membresia`).not.toMatch(
        /await assertShopMember/,
      );
    }
    expect(read(ROTA_DE_ESTORNO)).not.toMatch(/assertShopMember/);
  });

  it("IDOR=0 — detalhe e estorno autorizam contra a loja DA LINHA", () => {
    const regua = {
      "src/routes/api/payments/$paymentId.ts": /assertShopOwner\(ctx, found\.shopId\)/,
      [ROTA_DE_ESTORNO]: /assertDonaDaLoja\(ctx, found\.shopId\)/,
    };
    for (const [route, esperada] of Object.entries(regua)) {
      const src = read(route);
      expect(src).toMatch(/getPaymentRaw\(params\.paymentId\)/);
      expect(src).toMatch(esperada);
    }
  });
});

describe("EXACTLY_ONE_CONNECTED_ACCOUNT — concorrência no onboarding", () => {
  const src = read("src/lib/financeiro/payments.server.ts");

  it("a criação na Stripe usa chave de idempotência estável por loja", () => {
    // Esta versão não tinha chave NENHUMA: dois cliques simultâneos criavam
    // duas contas Express e a segunda sobrescrevia a primeira no banco,
    // deixando uma conta órfã em produção que ninguém mais alcança.
    expect(src).toMatch(/const idempotencyKey = `dz23_acct_\$\{shopId\}`/);
    expect(src).toMatch(/\{ idempotencyKey \}/);
  });

  it("a gravação do id é CONDICIONAL — nunca troca um id já gravado", () => {
    expect(src).toMatch(/\.is\("stripe_connected_account_id", null\)/);
    expect(src).toMatch(/const winner = await getAccountRow\(shopId\)/);
  });

  it("erro de idempotência concorrente da Stripe é tratado, não propagado", () => {
    expect(src).toMatch(/function isConcurrentIdempotency/);
    expect(src).toMatch(/statusCode === 409/);
  });

  it("a persistência do id nunca falha em silêncio", () => {
    expect(src).toContain("STRIPE_ACCOUNT_PERSIST_FAILED");
  });
});

describe("STRIPE_RETURN_URL — host cru quebrava o onboarding", () => {
  it("a base pública é normalizada com esquema", () => {
    // PUBLIC_APP_HOST vale `brizu.com.br` neste ambiente — sem
    // https://. Usado direto, gerava refresh_url inválido e a Stripe recusava.
    const src = read("src/lib/financeiro/payments.server.ts");
    expect(src).toMatch(/function appBase\(\)/);
    // a normalização mora na fonte única (correção 2): appBase só delega
    expect(src).toMatch(/return origemDoSite\(\);/);
    expect(origemDoSite({ PUBLIC_APP_HOST: "brizu.com.br" })).toBe("https://brizu.com.br");
    expect(src).toMatch(/const base = appBase\(\);/);
    // e nunca mais lendo PUBLIC_APP_HOST cru na montagem da URL
    expect(src).not.toMatch(/const base = process\.env\["PUBLIC_APP_HOST"\]/);
  });

  it("Connect não habilitado vira 503 com texto humano, não 500 opaco", () => {
    const src = read("src/lib/financeiro/payments.server.ts");
    expect(src).toMatch(/signed up for Connect/);
    expect(src).toMatch(/dashboard\.stripe\.com\/connect/);
  });
});

describe("AI_USAGE_STATUS — o registro de uso de IA fala a língua do banco", () => {
  /**
   * Escapou do portão genérico porque o valor chega por VARIÁVEL: o literal
   * mora no TIPO do helper. Com "success", todo registro de uso bem-sucedido
   * era recusado (CHECK aceita ok|error) e o controle de consumo de IA ficava
   * cego justamente no caminho feliz.
   */
  const REGISTRO = "src/lib/sofia/registro-de-uso-de-ia.server.ts";

  it("o tipo de status do registro de uso só admite valores aceitos pela CHECK", () => {
    // vale a última definição da regra, na ordem das migrações
    const regras = readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .flatMap((f) => [
        ...read(`supabase/migrations/${f}`).matchAll(
          /ai_usage_logs_status_check\s+CHECK\s*\(([^;]+)/g,
        ),
      ]);
    const noBanco = [...regras.at(-1)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    const tipo = /status:\s*("\w+"(?:\s*\|\s*"\w+")*);/.exec(read(REGISTRO))![1]!;
    expect([...tipo.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual(noBanco);
    expect(noBanco).toEqual(["error", "ok"]);
  });

  it("a capa do blog registra o erro sem o texto do provedor", () => {
    const src = read("src/lib/sofia/sofia-content.server.ts");
    const geracao = src.slice(src.indexOf("Images API"), src.indexOf("Default editorial local"));
    // o que vai para error_message: o tipo do erro, o código HTTP ou um motivo fixo, escrito aqui no código
    const seguro = /^(tipoDoErro\(e\)|`http_\$\{\w+\.status\}`|"[a-z_]+")$/;
    const motivos = [...geracao.matchAll(/openaiFailReason = ([^;]+);/g)].map((m) => m[1]!);
    const gravados = [...geracao.matchAll(/errorMessage: ([^\n]+),/g)].map((m) => m[1]!);
    expect(gravados).toContain("tipoDoErro(e)");
    expect(motivos.length).toBeGreaterThan(0);
    expect(
      [...motivos, ...gravados.filter((g) => g !== "openaiFailReason")].filter(
        (v) => !seguro.test(v),
      ),
    ).toEqual([]);
    expect(geracao).not.toMatch(/\.text\(\)|\.message\b(?!\?\.images)|String\(/);
  });

  it("nenhuma escrita em ai_usage_logs usa 'success' ou 'blocked'", () => {
    expect(read(REGISTRO)).toContain('from("ai_usage_logs")');
    expect(read(REGISTRO)).not.toMatch(/status: "(success|blocked)"/);
    // quem gera o uso não grava direto na tabela: passa pelo registro, cujo tipo só aceita ok ou error
    for (const arquivo of [
      "src/lib/sofia/sofia-content.server.ts",
      "src/routes/api/sofia/chat.ts",
    ]) {
      expect(read(arquivo), arquivo).not.toContain('from("ai_usage_logs")');
    }
  });
});

describe("NO_SHOW — a falta é um fato que acontece uma vez", () => {
  /**
   * A feature estava inteiramente morta: o INSERT gravava
   * charge_status='not_charged', valor que a CHECK recusa, e a função lançava —
   * nenhum evento de falta jamais foi registrado. Corrigido o vocabulário,
   * apareceu o próximo problema: nada impedia marcar a MESMA falta duas vezes,
   * e cada evento pode virar uma cobrança no cartão do cliente.
   *
   * Índice único `barber_no_show_events_um_por_agendamento` (migration
   * 20260827170000) é a trava definitiva; a consulta no código existe para
   * devolver o evento que já existe em vez de um erro de constraint.
   */
  const src = read("src/lib/financeiro/revenue-protection.functions.ts");
  const cobranca = read("src/lib/financeiro/revenue-charges.functions.ts");

  it("NO_SHOW_DOUBLE_CHARGE=0 — registrar duas vezes devolve o mesmo evento", () => {
    expect(src).toMatch(/alreadyRegistered: true/);
    expect(src).toMatch(/\.eq\("appointment_id", apt\.id\)/);
  });

  it("o vocabulário gravado é o que a CHECK aceita", () => {
    const aceitos = ["failed", "paid", "pending", "registered", "waived"];
    for (const arquivo of [src, cobranca]) {
      const escritos = [...arquivo.matchAll(/charge_status:\s*[^,\n]*?"(\w+)"/g)].map((m) => m[1]);
      for (const v of escritos) expect(aceitos, `charge_status '${v}'`).toContain(v);
    }
  });

  it("a guarda de 'já cobrado' compara com o valor que é de fato gravado", () => {
    // Comparava com 'succeeded', que nunca foi escrito porque também não existe
    // na CHECK: a guarda nunca casava e a mesma falta podia ser cobrada de novo.
    expect(cobranca).toMatch(/charge_status === "paid"/);
    expect(cobranca).not.toMatch(/charge_status === "succeeded"/);
  });

  it("cobrança feita e estado não gravado falha ALTO, não em silêncio", () => {
    expect(cobranca).toContain("NO_SHOW_STATE_PERSIST_FAILED");
  });
});

describe("devolver dinheiro ao cliente: a dona ou a sócia", () => {
  const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const ctx = (resposta: { data: unknown; error: unknown }) => {
    const rpc = vi.fn(async () => resposta);
    return {
      rpc,
      ctx: { userId: "u-1", supabase: { rpc } } as unknown as Parameters<
        typeof assertDonaDaLoja
      >[0],
    };
  };

  it("pergunta ao banco pela régua da dona ou sócia, com a pessoa da sessão", async () => {
    const c = ctx({ data: true, error: null });
    await expect(assertDonaDaLoja(c.ctx, LOJA)).resolves.toBeUndefined();
    expect(c.rpc).toHaveBeenCalledWith("brizu_dona_da_loja", { _shop_id: LOJA, _user_id: "u-1" });
  });

  it.each([
    ["não é", { data: false, error: null }],
    ["sem resposta", { data: null, error: null }],
    ["banco falhou", { data: true, error: { message: "x" } }],
  ])("%s: recusa", async (_caso, resposta) => {
    await expect(assertDonaDaLoja(ctx(resposta).ctx, LOJA)).rejects.toMatchObject({ status: 403 });
  });

  it("a rota de estorno confere antes de ler o pedido e de chamar a Stripe", () => {
    const rota = read(ROTA_DE_ESTORNO);
    const conferencia = rota.indexOf("await assertDonaDaLoja(ctx, found.shopId)");
    expect(conferencia).toBeGreaterThan(0);
    expect(conferencia).toBeLessThan(rota.indexOf("payments.requestRefund("));
    expect(rota).not.toContain("assertShopOwner");
  });
});
