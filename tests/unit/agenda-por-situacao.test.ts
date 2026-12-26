import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * F8 (B3 4.3): a aba "Por situação" tem uma coluna por situação da tela,
 * inclusive Chegou e Cancelado, agrupa pela situação da tela (toUiStatus, que
 * separa o check-in) e a palavra "Kanban" não aparece em nenhum texto visível.
 */
const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

describe("Agenda, aba Por situação", () => {
  const agenda = fonte("src/routes/_authenticated/admin/agenda.tsx");

  it("tem as seis colunas, na ordem do atendimento, com os nomes da lista central", async () => {
    // da declaração até o fim do .map(...)
    const bloco = /const KANBAN_COLUMNS[\s\S]*?\)\);/.exec(agenda)?.[0] ?? "";
    const lista = /\[([^\]]*)\]\s*as const/.exec(bloco)?.[1] ?? "";
    const situacoes = [...lista.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(situacoes).toEqual([
      "pending",
      "confirmed",
      "arrived",
      "completed",
      "no_show",
      "canceled",
    ]);
    expect(bloco).toContain("getStatusDef(status).label");
    const { getStatusDef } = await import("@/lib/appointment-status");
    expect(situacoes.map((s) => getStatusDef(s).label)).toEqual([
      "Aguardando",
      "Confirmado",
      "Chegou",
      "Finalizado",
      "Faltou",
      "Cancelado",
    ]);
  });

  it("agrupa pela situação da tela, com o check-in", () => {
    expect(agenda).toMatch(/toUiStatus\(r\.status, r\.checked_in_at\) === col\.status/);
  });

  it("os nomes das situações são os mesmos em todas as vistas, em português", async () => {
    const { APPOINTMENT_STATUS_DEFS } = await import("@/lib/appointment-status");
    expect(APPOINTMENT_STATUS_DEFS.arrived.label).toBe("Chegou");
    expect(APPOINTMENT_STATUS_DEFS.no_show.label).toBe("Faltou");
    const legenda = fonte("src/components/agenda/legenda-da-agenda.tsx");
    expect(legenda).toContain('{ label: "Faltou", status: "no_show" }');
    expect(legenda).not.toMatch(/label: "No-show"/);
  });

  it('"Kanban" não aparece em texto visível', () => {
    for (const arquivo of [
      "src/routes/_authenticated/admin/agenda.tsx",
      "src/components/marketing/vitrine-sistema.tsx",
    ]) {
      // tira identificadores de código (KanbanView, KANBAN_COLUMNS, value="kanban")
      const visivel = fonte(arquivo)
        .replace(/\bKanbanView\b|\bKANBAN_COLUMNS\b/g, "")
        .replace(/["']kanban["']/g, "");
      expect(visivel, arquivo).not.toMatch(/Kanban/);
    }
  });
});
