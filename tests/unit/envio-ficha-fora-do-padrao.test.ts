// Envio para cliente: a regra única (F23, migração 20261124002390; pedido do
// orquestrador, 2026-12-10). Todo caminho que lê clients.phone para mandar
// mensagem usa paraEnvioWhatsApp: só número do Brasil válido recebe; a ficha
// fora do padrão (estrangeira "+7 999 123 4567", sem dígito, malformada) é
// PULADA, com o motivo registrado, e nunca "consertada" com um 55 na frente
// (o que mandaria a mensagem para um brasileiro de DDD 79).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";

const CAMINHOS = [
  // aviso de status do agendamento (fila)
  "src/lib/realtime/channel-handlers.server.ts",
  // campanha da gestão
  "src/lib/realtime/campanha-whatsapp.server.ts",
  // confirmação, cancelamento, remarcação e lembretes da equipe
  "src/lib/barber-notifications.functions.ts",
  // aviso de falta cobrada
  "src/lib/financeiro/revenue-charges.functions.ts",
  // pedido de avaliação (cron)
  "src/routes/api/public/hooks/review-requests.ts",
  // oferta da lista de espera
  "src/lib/lista-espera.server.ts",
];

describe("os 6 caminhos de envio usam a regra única", () => {
  it.each(CAMINHOS)("%s", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    expect(src).toContain("paraEnvioWhatsApp(");
    // nenhum 55 posto à mão nem regra antiga de 55 pelo tamanho
    expect(src).not.toMatch(/`55\$\{/);
    expect(src).not.toMatch(/function normalizePhone/);
    expect(src).not.toContain("comDdi55PeloTamanho");
    expect(src).not.toContain("telefoneEnvioBR");
  });

  it("quem pula o envio registra o motivo (sem o número)", () => {
    for (const arquivo of [
      "src/lib/realtime/channel-handlers.server.ts",
      "src/lib/financeiro/revenue-charges.functions.ts",
      "src/lib/lista-espera.server.ts",
    ]) {
      expect(readFileSync(arquivo, "utf8")).toContain("MOTIVO_TELEFONE_FORA_DO_PADRAO");
    }
    expect(readFileSync("src/lib/realtime/campanha-whatsapp.server.ts", "utf8")).toContain(
      '_reason: "telefone_invalido"',
    );
    expect(readFileSync("src/lib/barber-notifications.functions.ts", "utf8")).toContain(
      'skipped: "invalid_phone"',
    );
    expect(readFileSync("src/routes/api/public/hooks/review-requests.ts", "utf8")).toContain(
      '"invalid_phone"',
    );
  });
});

describe("a ficha do remetente do WhatsApp vem só da regra do banco", () => {
  // as 5 consultas antigas por texto (.eq("phone", …)) da Sofia e da entrada
  // saíram; não podem voltar (condição do orquestrador, 2026-12-10)
  it.each([
    "src/lib/sofia/sofia-barber.server.ts",
    "src/lib/sofia/sofia-proposta.server.ts",
    "src/lib/atendimento/whatsapp-inbound.server.ts",
  ])("%s", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    expect(src).toContain("fichaPeloWhatsApp(");
    expect(src).not.toMatch(/\.eq\(\s*"phone"/);
  });
});

describe("ficha fora do padrão não gera destino", () => {
  it.each(["+7 999 123 4567", "+1 415 555 2671", "não informado", "119876543", "01198765432"])(
    "%j",
    (telefone) => {
      expect(paraEnvioWhatsApp(telefone)).toBeNull();
    },
  );

  it("a ficha do Brasil continua recebendo, com o 55", () => {
    expect(paraEnvioWhatsApp("79991234567")).toBe("5579991234567");
    expect(paraEnvioWhatsApp("+55 79 99123-4567")).toBe("5579991234567");
  });
});
