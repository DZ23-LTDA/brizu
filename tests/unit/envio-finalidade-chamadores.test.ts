// Teste de arquitetura do portão do envio (F27-10): todo caminho que envia
// WhatsApp está nesta lista, com a finalidade que declara. Um chamador NOVO quebra
// este teste até alguém decidir a finalidade e registrá-la aqui (revisão humana);
// o tipo FinalidadeDoEnvio, sem valor padrão, já impede esquecer o campo.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AVISO_OFERTA_POR_CAMPANHAS } from "@/lib/lembretes-aviso";

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(ts|tsx)$/.test(nome) ? [caminho.replaceAll("\\", "/")] : [];
  });
}

const FONTES = arquivos("src").map((caminho) => ({
  caminho,
  texto: readFileSync(caminho, "utf8"),
}));

/** Quem chama o envio de texto (hub, Evolution por loja, entrega de agendamento, modelo). */
const CHAMA_ENVIO =
  /\b(sendTextForShop|sendTemplate|deliverAppointmentMessage|deliverSeriesConfirmation|sendAudioForShop|sendMediaForShop)\(|\bhub\.sendText\(|\bsendText\(\{|\bawait sendMedia\(\{\s*to,/;

// arquivo -> finalidades que ele declara (ordem não importa)
const CHAMADORES: Record<string, string[]> = {
  "src/lib/appointment-delivery.server.ts": ["operacional"],
  "src/lib/atendimento/convite-de-retorno.server.ts": ["marketing"],
  "src/lib/atendimento/sair-das-ofertas.server.ts": ["resposta"],
  "src/lib/avisos/aviso-por-um-canal.server.ts": ["operacional"],
  "src/lib/barber-notifications.functions.ts": ["avaliacao"],
  "src/lib/clientes/review-notifications.functions.ts": ["operacional"],
  "src/lib/financeiro/revenue-charges.functions.ts": ["operacional"],
  "src/lib/lista-espera.server.ts": ["operacional"],
  "src/lib/realtime/campanha-whatsapp.server.ts": ["marketing"],
  "src/lib/realtime/channel-handlers.server.ts": ["operacional", "resposta"],
  "src/lib/sofia/sofia-barber.server.ts": ["resposta"],
  "src/lib/sofia/sofia-confirmacao-pendente.server.ts": ["operacional"],
  "src/lib/sofia/sofia-entrada-sem-agendamento.server.ts": ["resposta"],
  "src/lib/sofia/sofia-envio-whatsapp.server.ts": ["operacional"],
  "src/routes/api/public/evolution-webhook/$instanceId.ts": ["resposta"],
  "src/routes/api/public/hooks/barber-reminders.ts": ["operacional"],
  "src/routes/api/public/hooks/review-requests.ts": ["avaliacao"],
};
// as definições do próprio envio e do portão não são chamadores
const DEFINICOES = new Set([
  "src/lib/atendimento/evolution.server.ts",
  "src/lib/atendimento/whatsapp-hub.server.ts", // repassa a finalidade do chamador
  "src/lib/atendimento/finalidade-do-envio.ts",
  "src/lib/atendimento/portao-do-envio.server.ts",
]);

function finalidadesDe(texto: string): string[] {
  const achou = new Set<string>();
  if (/\bOPERACIONAL\b/.test(texto)) achou.add("operacional");
  if (/\bRESPOSTA\b/.test(texto)) achou.add("resposta");
  if (/\bavaliacao\(/.test(texto)) achou.add("avaliacao");
  if (/\boferta\(/.test(texto)) achou.add("marketing");
  return [...achou].sort();
}

describe("finalidade do envio de WhatsApp", () => {
  const chamadores = FONTES.filter(
    (f) => !DEFINICOES.has(f.caminho) && CHAMA_ENVIO.test(f.texto),
  ).map((f) => f.caminho);

  it("todo chamador do envio está na lista (chamador novo precisa declarar a finalidade)", () => {
    expect(chamadores.sort()).toEqual(Object.keys(CHAMADORES).sort());
  });

  it.each(Object.entries(CHAMADORES))("%s declara %j", (caminho, esperadas) => {
    const fonte = FONTES.find((f) => f.caminho === caminho)!;
    const declaradas = finalidadesDe(fonte.texto);
    for (const f of esperadas) expect(declaradas).toContain(f);
    // resposta passa por número que saiu da conta: só quem está na lista a declara
    if (!esperadas.includes("resposta")) expect(declaradas).not.toContain("resposta");
    // marketing só existe na campanha e no convite de retorno
    if (!esperadas.includes("marketing")) expect(declaradas).not.toContain("marketing");
  });

  it("a Sofia não manda o áudio de uma mensagem cujo texto o portão recusou", () => {
    const sofia = FONTES.find((f) => f.caminho === "src/lib/sofia/sofia-barber.server.ts")!.texto;
    const recusa = sofia.indexOf('sendRes.skipped === "envio_bloqueado"');
    const audio = sofia.indexOf("await sendAudioForShop(");
    expect(recusa).toBeGreaterThan(0);
    expect(audio).toBeGreaterThan(recusa);
    // a finalidade declarada e, desde o R50 lote 2, a reconferência da reserva
    // do envio logo antes do POST (antesDoPost): nenhum dos dois pode sumir
    expect(sofia).toMatch(
      /sendAudioForShop\(\s*shopId,\s*c\.phone,\s*audio\.base64,\s*RESPOSTA,\s*antesDoPost,?\s*\)/,
    );
  });

  it("a primitiva da Evolution (sendText por instância) só serve à conta: o código de acesso e os avisos de resgate e de saída do segundo fator", () => {
    // o OTP é de LOGIN (conta, não loja): transacional por natureza, sem loja nem
    // cliente para o portão. Os avisos de resgate (20261124003445) e de saída do segundo fator (20261124003538)
    // também: vão ao número da própria conta, pela instância da plataforma. Qualquer outro uso quebra aqui.
    const usaPrimitiva =
      /\{[^}]*\bsendText\b[^}]*\}\s*=\s*await import\("@\/lib\/atendimento\/evolution\.server"\)|import \{[^}]*\bsendText\b[^}]*\} from "@\/lib\/atendimento\/evolution\.server"/;
    const quem = FONTES.filter((f) => !DEFINICOES.has(f.caminho) && usaPrimitiva.test(f.texto)).map(
      (f) => f.caminho,
    );
    // o aviso da correção (20261124003740) vai ao número da própria pessoa que pediu, pela instância da plataforma
    const avisosDaConta = [
      "src/lib/conta/resgate.server.ts",
      "src/lib/conta/saida-do-fator.server.ts",
      "src/lib/lgpd/aviso-de-correcao.server.ts",
    ];
    expect(quem.sort()).toEqual(
      [
        "src/lib/conta/codigo-de-exclusao.server.ts",
        "src/lib/conta/codigo-do-whatsapp.server.ts",
        ...avisosDaConta,
      ].sort(),
    );
    for (const caminho of avisosDaConta) {
      expect(FONTES.find((f) => f.caminho === caminho)!.texto).toContain(
        "pareceInstanciaDeLoja(instancia)",
      );
    }
  });

  it("o pedido de avaliação do cron lê o cliente do agendamento (o portão depende dele)", () => {
    const cron = FONTES.find(
      (f) => f.caminho === "src/routes/api/public/hooks/review-requests.ts",
    )!;
    expect(cron.texto).toMatch(/"id, shop_id, client_id, starts_at, [^"]*clients!inner/);
  });

  it("só a campanha e o convite de retorno declaram oferta (marketing)", () => {
    const quem = FONTES.filter(
      (f) => /\boferta\(/.test(f.texto) || /tipo: "marketing"/.test(f.texto),
    )
      .map((f) => f.caminho)
      .filter((c) => !DEFINICOES.has(c));
    expect(quem.sort()).toEqual([
      "src/lib/atendimento/convite-de-retorno.server.ts",
      "src/lib/realtime/campanha-whatsapp.server.ts",
    ]);
  });

  it("nenhum chamador passa a finalidade por um valor padrão escondido", () => {
    const hub = FONTES.find((f) => f.caminho === "src/lib/atendimento/whatsapp-hub.server.ts")!;
    expect(hub.texto).toMatch(/finalidade: FinalidadeDoEnvio;/);
    expect(hub.texto).not.toMatch(/finalidade\??: FinalidadeDoEnvio = /);
    const evo = FONTES.find((f) => f.caminho === "src/lib/atendimento/evolution.server.ts")!;
    expect(evo.texto).toMatch(/options: OpcoesDeEnvio,/);
  });

  it("lembrete personalizado é operacional por declaração e o formulário avisa onde vai a oferta", () => {
    const cron = FONTES.find(
      (f) => f.caminho === "src/routes/api/public/hooks/barber-reminders.ts",
    )!;
    const trecho = cron.texto.slice(cron.texto.indexOf('kind: "custom_reminder"'));
    expect(trecho.slice(0, 600)).toMatch(/finalidade: OPERACIONAL/);
    expect(AVISO_OFERTA_POR_CAMPANHAS).toMatch(/Campanhas/);
    const tela = FONTES.find((f) => f.caminho === "src/routes/_authenticated/admin/lembretes.tsx")!;
    expect(tela.texto).toContain("AVISO_OFERTA_POR_CAMPANHAS");
  });
});
