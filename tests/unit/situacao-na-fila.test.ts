import { expect, it } from "vitest";
import { situacaoNaFila } from "@/lib/agenda/situacao-na-fila";

const agora = new Date("2026-12-01T12:00:00Z");
const linha = (muda: Record<string, unknown> = {}) => ({
  status: "waiting",
  window_end: "2026-12-02T12:00:00Z",
  offered_at: null,
  ...muda,
});

it("a situação sai dos dados: aguardando, avisada, prazo encerrado, reservou", () => {
  expect(situacaoNaFila(linha(), false, agora)).toBe("Aguardando");
  expect(situacaoNaFila(linha({ offered_at: "2026-12-01T10:00:00Z" }), false, agora)).toBe(
    "Avisada, aguardando",
  );
  expect(situacaoNaFila(linha({ window_end: "2026-12-01T11:00:00Z" }), false, agora)).toBe(
    "Prazo encerrado",
  );
  expect(situacaoNaFila(linha(), true, agora)).toBe("Reservou");
});

it("o que a equipe marcou à mão vale mais que o cálculo", () => {
  expect(situacaoNaFila(linha({ status: "canceled" }), true, agora)).toBe("Cancelada");
});
