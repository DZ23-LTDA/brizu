import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { origemDoSite } from "@/lib/config/publico";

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
  "src/routes/api/payments/$paymentId/refund.ts",
];

describe("PAYMENTS_AUTHZ — recebimentos são OWNER-only", () => {
  it("nenhuma rota de recebimento autoriza por membresia", () => {
    for (const route of OWNER_ONLY_PAYMENT_ROUTES) {
      const src = read(route);
      expect(src, `${route} deveria exigir dono`).toMatch(/assertShopOwner/);
      expect(src, `${route} não pode autorizar por membresia`).not.toMatch(
        /await assertShopMember/,
      );
    }
  });

  it("IDOR=0 — detalhe e estorno autorizam contra a loja DA LINHA", () => {
    for (const route of [
      "src/routes/api/payments/$paymentId.ts",
      "src/routes/api/payments/$paymentId/refund.ts",
    ]) {
      const src = read(route);
      expect(src).toMatch(/getPaymentRaw\(params\.paymentId\)/);
      expect(src).toMatch(/assertShopOwner\(ctx, found\.shopId\)/);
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
  it("o tipo de status do logUsage só admite valores aceitos pela CHECK", () => {
    const src = read("src/lib/sofia/sofia-content.server.ts");
    expect(src).toMatch(/status:\s*"ok"\s*\|\s*"error";/);
    expect(src).not.toMatch(/status:\s*"success"\s*\|/);
  });

  it("a capa do blog registra o erro sem o texto do provedor", () => {
    const src = read("src/lib/sofia/sofia-content.server.ts");
    const geracao = src.slice(src.indexOf("Images API"), src.indexOf("Default editorial local"));
    expect(geracao).toContain("error: tipoDoErro(e)");
    expect(geracao).not.toMatch(/\.text\(\)|\be\.message\b|String\(e\)/);
  });

  it("nenhuma escrita em ai_usage_logs usa 'success' ou 'blocked'", () => {
    for (const arquivo of [
      "src/lib/sofia/sofia-content.server.ts",
      "src/routes/api/sofia/chat.ts",
    ]) {
      const src = read(arquivo);
      const i = src.indexOf('from("ai_usage_logs")');
      if (i === -1) continue;
      const bloco = src.slice(i, src.indexOf("});", i));
      expect(bloco, arquivo).not.toMatch(/status: "(success|blocked)"/);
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
