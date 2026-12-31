/** Ação sensível só segue com entrada de até 15 minutos (20261124003415). Quem decide é o banco; sem resposta, não segue. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { exigirConfirmacao } from "@/lib/conta/confirmacao";
import { CONFIRMACAO_NECESSARIA } from "@/lib/conta/pedir-confirmacao";

const banco = (r: { data: unknown; error: unknown }) => ({ rpc: vi.fn(async () => r) });

describe("exigirConfirmacao", () => {
  it("entrada recente passa", async () => {
    await expect(exigirConfirmacao(banco({ data: true, error: null }))).resolves.toBeUndefined();
  });
  it("entrada antiga é recusada com a frase que a tela reconhece", async () => {
    await expect(exigirConfirmacao(banco({ data: false, error: null }))).rejects.toThrow(
      CONFIRMACAO_NECESSARIA,
    );
  });
  it("banco fora também não passa", async () => {
    await expect(exigirConfirmacao(banco({ data: null, error: {} }))).rejects.toThrow(
      "Tente de novo",
    );
  });
});

describe("as ações sensíveis pedem a confirmação", () => {
  it.each([
    ["src/lib/atendimento/whatsapp-hub.functions.ts", "switchWhatsAppProvider"],
    ["src/lib/atendimento/whatsapp-hub.functions.ts", "updateMetaCredentials"],
    ["src/lib/atendimento/embedded-signup.functions.ts", "finalizarMetaEmbeddedSignup"],
    ["src/lib/atendimento/evolution.functions.ts", "evolutionConnect"],
    ["src/lib/loja/shop-access.functions.ts", "inviteShopMember"],
    ["src/lib/loja/acesso-do-profissional.functions.ts", "convidarProfissional"],
    ["src/lib/loja/acesso-do-profissional.functions.ts", "reenviarConviteDoProfissional"],
  ])("%s: %s", (arquivo, funcao) => {
    const codigo = readFileSync(arquivo, "utf8");
    const trecho = codigo.slice(codigo.indexOf(`export const ${funcao} =`));
    expect(trecho.slice(0, 160)).toContain(".middleware([requireConfirmacao])");
  });

  it("conta de recebimento: depois de provar que é a dona, antes de falar com a Stripe", () => {
    const rota = readFileSync("src/routes/api/shops/$shopId/payments/stripe/onboarding.ts", "utf8");
    const dona = rota.indexOf("await assertShopOwner(");
    const confirma = rota.indexOf("await assertConfirmacao(");
    expect(dona).toBeGreaterThan(-1);
    expect(confirma).toBeGreaterThan(dona);
    expect(rota.indexOf("stripeConnectOnboarding(")).toBeGreaterThan(confirma);
  });
});
