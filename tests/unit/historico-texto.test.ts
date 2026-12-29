import { describe, expect, it } from "vitest";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";
import { textoDoHistorico, type LinhaDoHistorico } from "@/lib/agenda/historico-texto";

// 2026-12-21 17:32 UTC = 14:32 em São Paulo
const AGORA = "2026-12-21T17:32:00.000Z";
const HOJE = "2026-12-21";
const linha = (o: Partial<LinhaDoHistorico>): LinhaDoHistorico => ({
  criado_em: AGORA,
  evento: "status",
  de: "confirmed",
  para: "no_show",
  quem: "Ana",
  origem: "equipe",
  motivo: null,
  ...o,
});

describe("textoDoHistorico", () => {
  it('"Falta marcada por Ana, 14:32" (a hora é a da loja)', () => {
    expect(textoDoHistorico(linha({}), FUSO_PLATAFORMA, HOJE)).toBe("Falta marcada por Ana, 14:32");
  });

  it('na loja de Manaus a hora, o dia e o "hoje" são os de lá', () => {
    // 03:30 UTC de 22/12 = 23:30 de 21/12 em Manaus (e 00:30 de 22/12 em Brasília)
    const tarde = linha({ criado_em: "2026-12-22T03:30:00.000Z" });
    expect(textoDoHistorico(tarde, "America/Manaus", HOJE)).toBe("Falta marcada por Ana, 23:30");
    expect(textoDoHistorico(tarde, "America/Manaus", "2026-12-22")).toBe(
      "Falta marcada por Ana, 21/12 23:30",
    );
  });

  it("em outro dia leva a data", () => {
    expect(textoDoHistorico(linha({}), FUSO_PLATAFORMA, "2026-12-22")).toBe(
      "Falta marcada por Ana, 21/12 14:32",
    );
  });

  it("chegada, chegada pelo QR, chegada desfeita com motivo e falta desfeita", () => {
    expect(
      textoDoHistorico(
        linha({ evento: "checkin", para: "confirmed", quem: "Rui" }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Chegada registrada por Rui, 14:32");
    expect(
      textoDoHistorico(
        linha({ evento: "checkin", origem: "checkin_qr", quem: null }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Chegada pelo QR do cliente pelo sistema, 14:32");
    expect(
      textoDoHistorico(
        linha({ evento: "desfazer_chegada", quem: "Dona", motivo: " cliente errado " }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Chegada desfeita por Dona, 14:32 — cliente errado");
    expect(
      textoDoHistorico(
        linha({ origem: "desfazer_falta", para: "confirmed" }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Falta desfeita por Ana, 14:32");
    expect(
      textoDoHistorico(
        linha({ origem: "desfazer_conclusao", para: "confirmed", motivo: "atendimento errado" }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Conclusão desfeita por Ana, 14:32 — atendimento errado");
    // o cadastro foi anonimizado (20261124003589)
    expect(
      textoDoHistorico(
        linha({ origem: "desfazer_conclusao", para: "confirmed", motivo: "[removido]" }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Conclusão desfeita por Ana, 14:32 — texto apagado por privacidade");
  });

  it("situações e eventos conhecidos; desconhecido não quebra", () => {
    const t = (o: Partial<LinhaDoHistorico>) => textoDoHistorico(linha(o), FUSO_PLATAFORMA, HOJE);
    expect(t({ para: "confirmed" })).toMatch(/^Confirmado por Ana/);
    expect(t({ para: "canceled" })).toMatch(/^Cancelado por Ana/);
    expect(t({ para: "completed" })).toMatch(/^Concluído por Ana/);
    expect(t({ para: "pending" })).toMatch(/^Marcado como pendente por Ana/);
    expect(t({ evento: "horario" })).toMatch(/^Horário alterado/);
    expect(t({ evento: "pacote" })).toMatch(/^Sessão do pacote usada/);
    expect(t({ evento: "ficha" })).toMatch(/^Passado para a ficha certa por Ana/);
    expect(
      t({
        evento: "aviso_segurado",
        quem: null,
        motivo: "limite de 2 mensagens por dia para este número",
      }),
    ).toMatch(/^Mensagem não enviada pelo sistema, .* — limite de 2 mensagens/);
    expect(t({ evento: "pacote_estorno" })).toMatch(/^Sessão do pacote devolvida/);
    expect(t({ evento: "recorrencia" })).toMatch(/^Repetição criada/);
    expect(t({ evento: "novo_tipo", para: null })).toMatch(/^Atendimento alterado/);
    expect(t({ para: "estranho" })).toMatch(/^Situação alterada/);
  });

  it('o cliente aparece como "(cliente)": "Remarcado por João (cliente)"', () => {
    expect(
      textoDoHistorico(
        linha({ evento: "horario", para: "confirmed", quem: "João", quem_e_cliente: true }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Remarcado por João (cliente), 14:32");
    // a equipe que remarca não leva o "(cliente)"
    expect(
      textoDoHistorico(
        linha({ evento: "horario", quem: "Rui", quem_e_cliente: false }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Horário alterado por Rui, 14:32");
  });

  it('troca de profissional: "Profissional trocado de Rui para Ana por <quem>"', () => {
    const troca = {
      evento: "horario",
      de_profissional: "Rui",
      para_profissional: "Ana",
      mudou_horario: false,
      para: "confirmed",
    };
    expect(textoDoHistorico(linha({ ...troca, quem: "Dona" }), FUSO_PLATAFORMA, HOJE)).toBe(
      "Profissional trocado de Rui para Ana por Dona, 14:32",
    );
    expect(
      textoDoHistorico(
        linha({ ...troca, quem: "Dona", mudou_horario: true }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Profissional trocado de Rui para Ana e horário alterado por Dona, 14:32");
    // só o horário mudou (sem os nomes): continua "Horário alterado"
    expect(
      textoDoHistorico(
        linha({ evento: "horario", quem: "Rui", mudou_horario: true }),
        FUSO_PLATAFORMA,
        HOJE,
      ),
    ).toBe("Horário alterado por Rui, 14:32");
  });

  it("nunca mostra um identificador: sem nome vira o que o banco mandou", () => {
    expect(textoDoHistorico(linha({ quem: "Equipe" }), FUSO_PLATAFORMA, HOJE)).toBe(
      "Falta marcada por Equipe, 14:32",
    );
    expect(textoDoHistorico(linha({ quem: null }), FUSO_PLATAFORMA, HOJE)).toBe(
      "Falta marcada pelo sistema, 14:32",
    );
  });
});
