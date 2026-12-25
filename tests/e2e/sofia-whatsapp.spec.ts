/**
 * A Sofia no WhatsApp, de ponta a ponta e sem nada de verdade (I1, F3b): a mensagem do
 * cliente chega pelo webhook da Evolution, a fila da Sofia é drenada pela rota do cron,
 * a IA SIMULADA (scripts/e2e/ia-simulada.mjs) responde e a resposta sai pela Evolution
 * SIMULADA (scripts/e2e/evolution-simulada.mjs). Só pela API: não abre navegador.
 * Cada caso usa o SEU telefone (DDD 23, inexistente no Brasil) e o SEU marcador
 * `[e2e:<marcador>]` no texto (a IA simulada o registra, e é por ele que o spec sabe
 * se a IA foi chamada para aquele caso). A loja, o segredo do webhook e os telefones
 * vêm do executor (scripts/e2e/sofia-whatsapp-banco-local.sh), que depois confere o
 * ESTADO NO BANCO de cada caso: este spec confere o que se vê de fora (HTTP e os
 * registros das duas simuladas).
 *
 *   (a) caminho feliz: a mensagem entra, a fila é drenada e sai UMA resposta;
 *   (b) a MESMA mensagem entregue duas vezes (a Evolution reenvia): UMA resposta;
 *   (c) segredo do webhook errado ou ausente: 401, nada é gravado nem respondido;
 *   (d) IA fora do ar (a simulada responde 503): a Sofia NÃO inventa resposta; o cliente
 *       recebe UMA vez o aviso de instabilidade, que o próprio produto escolheu;
 *   (e) pedido de atendente: o webhook responde sozinho "já estou chamando alguém", a
 *       conversa vai para a equipe e a IA NÃO é chamada nem a fila da Sofia recebe item.
 *
 * Nenhum segredo, telefone ou texto de cliente vai para a saída: os cabeçalhos
 * ficam em variáveis e as chamadas usam fetch (fora do trace do Playwright).
 */
import { existsSync, readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

const INSTANCIA = "dz23_e17f00000000400080000000";
const RESPOSTA_DA_IA = "Resposta simulada da Sofia";
// os textos fixos do produto (src/lib/atendimento/mensagens-whatsapp.ts), em pedaços estáveis
const AVISO_DE_INSTABILIDADE = "Estou com uma instabilidade no sistema";
const CHAMANDO_ATENDENTE = "já estou chamando alguém";

// três chamadas à fila + espera da resposta: mais que os 30 s padrão
test.describe.configure({ mode: "serial", timeout: 180_000 });

type RegistroEvolution = { tipo?: string; instancia?: string; numero?: string; texto?: string };
type RegistroIa = { chamada?: number; marcador?: string | null };

function lerJsonl<T>(arquivo: string): T[] {
  // a simulada só cria o registro no primeiro envio: sem arquivo, nenhuma linha
  const texto = existsSync(arquivo) ? readFileSync(arquivo, "utf8") : "";
  return texto
    .split("\n")
    .filter(Boolean)
    .flatMap((linha) => {
      try {
        return [JSON.parse(linha) as T];
      } catch {
        // uma linha truncada (a simulada morta no meio de uma gravação) não derruba a leitura
        return [];
      }
    });
}

const base = () => requireE2EEnv("E2E_BASE_URL").replace(/\/$/, "");

/** textos que a Evolution simulada enviou a este telefone, pela instância da loja */
function textosEnviados(telefone: string): RegistroEvolution[] {
  const registros = lerJsonl<RegistroEvolution>(requireE2EEnv("EVOLUTION_SIMULADA_LOG"));
  return registros.filter(
    (r) =>
      r.tipo === "texto" &&
      r.instancia === INSTANCIA &&
      (r.numero ?? "").replace(/\D/g, "").endsWith(telefone),
  );
}

/** quantas vezes a IA simulada foi chamada com este marcador */
function chamadasDaIa(marcador: string): number {
  return lerJsonl<RegistroIa>(requireE2EEnv("IA_SIMULADA_LOG")).filter(
    (r) => r.marcador === marcador,
  ).length;
}

/** o evento que a Evolution manda ao webhook; o instante é o de agora (data relativa) */
function evento(
  telefone: string,
  idDaMensagem: string,
  marcador: string,
  texto = "Oi, que horas vocês abrem hoje?",
) {
  return {
    event: "messages.upsert",
    instance: INSTANCIA,
    data: {
      key: { id: idDaMensagem, remoteJid: `55${telefone}@s.whatsapp.net`, fromMe: false },
      pushName: "Cliente E2E Sofia",
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: { conversation: `${texto} [e2e:${marcador}]` },
    },
  };
}

async function postarNoWebhook(corpo: unknown, segredo: string | null): Promise<number> {
  const cabecalhos: Record<string, string> = { "content-type": "application/json" };
  if (segredo !== null) cabecalhos.authorization = `Bearer ${segredo}`;
  const r = await fetch(`${base()}/api/public/evolution-webhook/${INSTANCIA}`, {
    method: "POST",
    headers: cabecalhos,
    body: JSON.stringify(corpo),
  });
  return r.status;
}

/** uma passada da fila da Sofia, com o segredo do cron (nunca impresso) */
async function drenarUmaVez(): Promise<void> {
  const r = await fetch(`${base()}/api/public/hooks/sofia-outbox`, {
    method: "POST",
    headers: { "x-cron-secret": requireE2EEnv("CRON_SECRET") },
  });
  expect(r.status, "a rota da fila da Sofia respondeu").toBe(200);
}

const dormir = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** drena a fila até o telefone receber `esperados` textos (ou o prazo acabar) */
async function drenarAte(telefone: string, esperados: number): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await drenarUmaVez();
    if (textosEnviados(telefone).length >= esperados) return;
    await dormir(1_500);
  }
}

/** mais passadas da fila e uma espera: nada a mais pode sair (reenvio, duplicata) */
async function confirmarQueNadaSaiuAMais(telefone: string, esperados: number): Promise<void> {
  await drenarUmaVez();
  await dormir(3_000);
  await drenarUmaVez();
  expect(textosEnviados(telefone)).toHaveLength(esperados);
}

test.beforeAll(() => {
  assertMutableE2ETarget("Sofia no WhatsApp");
});

test("(a) a mensagem do cliente recebe UMA resposta da Sofia, pela IA e pela Evolution simuladas", async () => {
  const segredo = requireE2EEnv("E2E_SOFIA_SEGREDO");
  const telefone = requireE2EEnv("E2E_SOFIA_TEL_FELIZ");
  const token = requireE2EEnv("E2E_SOFIA_TOKEN");
  expect(textosEnviados(telefone)).toHaveLength(0);

  const status = await postarNoWebhook(evento(telefone, `E2E${token}FELIZ`, "feliz"), segredo);
  expect(status, "o webhook aceitou a mensagem").toBe(200);

  await drenarAte(telefone, 1);
  const enviados = textosEnviados(telefone);
  expect(enviados, "a Sofia respondeu uma vez").toHaveLength(1);
  expect(enviados[0]?.texto ?? "").toContain(RESPOSTA_DA_IA);
  expect(chamadasDaIa("feliz"), "a IA simulada foi chamada para este caso").toBeGreaterThanOrEqual(
    1,
  );

  await confirmarQueNadaSaiuAMais(telefone, 1);
});

test("(b) a mesma mensagem entregue duas vezes recebe UMA resposta só", async () => {
  const segredo = requireE2EEnv("E2E_SOFIA_SEGREDO");
  const telefone = requireE2EEnv("E2E_SOFIA_TEL_DUPLICADA");
  const token = requireE2EEnv("E2E_SOFIA_TOKEN");
  const corpo = evento(telefone, `E2E${token}DUPLICADA`, "duplicada");

  expect(await postarNoWebhook(corpo, segredo), "1ª entrega").toBe(200);
  expect(await postarNoWebhook(corpo, segredo), "reentrega da Evolution").toBe(200);

  await drenarAte(telefone, 1);
  expect(textosEnviados(telefone), "a Sofia respondeu uma vez").toHaveLength(1);
  await confirmarQueNadaSaiuAMais(telefone, 1);
});

test("(c) segredo do webhook errado ou ausente: 401, nada gravado nem respondido", async () => {
  const segredo = requireE2EEnv("E2E_SOFIA_SEGREDO");
  const telefone = requireE2EEnv("E2E_SOFIA_TEL_SEGREDO");
  const token = requireE2EEnv("E2E_SOFIA_TOKEN");
  const corpo = evento(telefone, `E2E${token}SEGREDO`, "segredo-errado");

  // do mesmo tamanho do verdadeiro, para provar a comparação e não só o tamanho
  const errado = segredo.replace(/./g, "x");
  expect(await postarNoWebhook(corpo, errado), "segredo errado").toBe(401);
  expect(await postarNoWebhook(corpo, null), "sem segredo").toBe(401);

  await drenarUmaVez();
  await dormir(3_000);
  await drenarUmaVez();
  expect(textosEnviados(telefone), "nada saiu").toHaveLength(0);
  expect(chamadasDaIa("segredo-errado"), "a IA nem foi chamada").toBe(0);
});

/** liga ou desliga a falha da IA simulada (o modo vale para o servidor todo) */
async function modoDaIa(modo: "ok" | "erro"): Promise<void> {
  const porta = process.env.IA_SIMULADA_PORTA?.trim() || "4030";
  const r = await fetch(`http://127.0.0.1:${porta}/controle`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ modo }),
  });
  expect(r.status, "a IA simulada aceitou o modo").toBe(200);
}

test.afterAll(async () => {
  // a IA nunca fica quebrada para quem vem depois, nem se um caso falhar
  await modoDaIa("ok").catch(() => undefined);
});

test("(d) IA fora do ar: nenhuma resposta inventada, o cliente recebe UMA vez o aviso de instabilidade", async () => {
  const segredo = requireE2EEnv("E2E_SOFIA_SEGREDO");
  const telefone = requireE2EEnv("E2E_SOFIA_TEL_FORA_DO_AR");
  const token = requireE2EEnv("E2E_SOFIA_TOKEN");

  try {
    await modoDaIa("erro");
    const status = await postarNoWebhook(
      evento(telefone, `E2E${token}FORA`, "fora-do-ar"),
      segredo,
    );
    expect(status, "o webhook aceitou a mensagem").toBe(200);

    await drenarAte(telefone, 1);
    const enviados = textosEnviados(telefone);
    expect(enviados, "o cliente recebeu uma mensagem só").toHaveLength(1);
    expect(enviados[0]?.texto ?? "").toContain(AVISO_DE_INSTABILIDADE);
    expect(enviados[0]?.texto ?? "").not.toContain(RESPOSTA_DA_IA);
    expect(chamadasDaIa("fora-do-ar"), "a IA foi tentada").toBeGreaterThanOrEqual(1);
    await confirmarQueNadaSaiuAMais(telefone, 1);
  } finally {
    await modoDaIa("ok");
  }
});

test("(e) pedido de atendente: a conversa vai para a equipe e a IA não é chamada", async () => {
  const segredo = requireE2EEnv("E2E_SOFIA_SEGREDO");
  const telefone = requireE2EEnv("E2E_SOFIA_TEL_ATENDENTE");
  const token = requireE2EEnv("E2E_SOFIA_TOKEN");

  const status = await postarNoWebhook(
    evento(telefone, `E2E${token}ATENDENTE`, "atendente", "Oi, quero falar com um atendente"),
    segredo,
  );
  expect(status, "o webhook aceitou a mensagem").toBe(200);

  // a confirmação sai do próprio webhook, sem a fila da Sofia
  for (let i = 0; i < 10 && textosEnviados(telefone).length < 1; i++) await dormir(1_000);
  const enviados = textosEnviados(telefone);
  expect(enviados, "o cliente recebeu a confirmação").toHaveLength(1);
  expect(enviados[0]?.texto ?? "").toContain(CHAMANDO_ATENDENTE);

  await confirmarQueNadaSaiuAMais(telefone, 1);
  expect(chamadasDaIa("atendente"), "a IA não foi chamada").toBe(0);
});
