#!/usr/bin/env node
/**
 * IA simulada para o e2e da Sofia (só loopback, sem dependências).
 *
 * Responde o mínimo que o roteador de IA do app usa quando a válvula SOFIA_IA_SIMULADA
 * está ligada (src/lib/config/ambiente.server.ts, conferirIaSimulada):
 *   GET  /health                  prontidão
 *   POST /v1/chat/completions     resposta FIXA no formato da OpenAI (sem chamada de ferramenta)
 *   POST /controle                {"modo":"ok"|"erro"}: com "erro" toda consulta responde 503
 *                                 (o caso "IA fora do ar"); volta com "ok"
 * Só inicia com SOFIA_AMBIENTE_DE_TESTE=e2e e só escuta em 127.0.0.1: nunca responde em
 * produção. Cada consulta vira uma linha JSON em IA_SIMULADA_LOG com SÓ a contagem, o
 * instante e o marcador do teste (um `[e2e:<id>]` dentro da mensagem): nunca o texto da
 * conversa nem o telefone.
 *
 * Só responde sem streaming (JSON): o fluxo do WhatsApp usa generateText; o chat do painel,
 * que usa streamText, está fechado até o I1 fechar.
 *
 * Variáveis: SOFIA_AMBIENTE_DE_TESTE (=e2e, obrigatória), IA_SIMULADA_LOG (obrigatória),
 * IA_SIMULADA_PORTA (padrão 4020), IA_SIMULADA_RESPOSTA (texto fixo da resposta).
 */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

if (process.env.SOFIA_AMBIENTE_DE_TESTE !== "e2e") {
  console.error("recusado: a IA simulada só inicia com SOFIA_AMBIENTE_DE_TESTE=e2e");
  process.exit(2);
}
const arquivoDeLog = process.env.IA_SIMULADA_LOG ?? "";
const porta = Number(process.env.IA_SIMULADA_PORTA || 4020);
if (!arquivoDeLog || !Number.isInteger(porta) || porta < 0 || porta > 65535) {
  console.error("IA_SIMULADA_LOG e uma IA_SIMULADA_PORTA válida são obrigatórias");
  process.exit(2);
}
const RESPOSTA = process.env.IA_SIMULADA_RESPOSTA ?? "Resposta simulada da Sofia.";
const LIMITE_CORPO = 256 * 1024;
// só letras e hífen: um número (telefone) nunca cabe num marcador
const MARCADOR = /\[e2e:([a-z][a-z-]{0,39})\]/g;

let modo = "ok";
let chamadas = 0;

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const partes = [];
    req.on("data", (d) => {
      total += d.length;
      if (total > LIMITE_CORPO) {
        reject(new Error("corpo grande demais"));
        return;
      }
      partes.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(partes).toString("utf8")));
    req.on("error", reject);
  });
}

/** o último marcador do teste dentro das mensagens, ou null; o texto em si nunca sai daqui */
function marcadorDe(corpo) {
  let achado = null;
  try {
    for (const m of JSON.parse(corpo).messages ?? []) {
      const texto = typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? "");
      for (const x of texto.matchAll(MARCADOR)) achado = x[1];
    }
  } catch {
    /* corpo inválido: sem marcador */
  }
  return achado;
}

function responder(res, status, objeto) {
  const texto = JSON.stringify(objeto);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(texto),
  });
  res.end(texto);
}

const servidor = createServer(async (req, res) => {
  try {
    const caminho = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method === "GET" && caminho === "/health") return responder(res, 200, { ok: true });
    if (req.method === "POST" && caminho === "/controle") {
      const novo = JSON.parse((await lerCorpo(req)) || "{}").modo;
      if (novo !== "ok" && novo !== "erro") return responder(res, 400, { erro: "modo inválido" });
      modo = novo;
      return responder(res, 200, { modo });
    }
    if (req.method === "POST" && caminho === "/v1/chat/completions") {
      const corpo = await lerCorpo(req);
      chamadas += 1;
      try {
        appendFileSync(
          arquivoDeLog,
          `${JSON.stringify({ chamada: chamadas, em: new Date().toISOString(), marcador: marcadorDe(corpo) })}\n`,
        );
      } catch {
        process.stderr.write("ia-simulada não conseguiu gravar o log\n");
        return responder(res, 500, { erro: "log da IA simulada não gravável" });
      }
      // a simulada só responde sem streaming (generateText): streamText falha claro, não obscuro
      let pedido = {};
      try {
        pedido = JSON.parse(corpo);
      } catch {
        /* corpo inválido: tratado como sem stream */
      }
      if (pedido.stream === true) {
        return responder(res, 400, { erro: "a IA simulada não suporta streaming" });
      }
      if (modo === "erro")
        return responder(res, 503, { error: { message: "IA simulada fora do ar" } });
      return responder(res, 200, {
        id: `chatcmpl-e2e-${chamadas}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "ia-simulada",
        choices: [
          { index: 0, message: { role: "assistant", content: RESPOSTA }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }
    return responder(res, 404, { erro: "não existe" });
  } catch (erro) {
    if (res.writableEnded) return undefined;
    const grande = erro instanceof Error && erro.message === "corpo grande demais";
    return responder(res, grande ? 413 : 400, {
      erro: grande ? "corpo grande demais" : "pedido inválido",
    });
  }
});

servidor.on("error", (erro) => {
  // o exit só depois de a mensagem sair (em pipe a escrita é assíncrona)
  process.stderr.write(`ia-simulada não conseguiu escutar: ${erro.code ?? "erro"}\n`, () =>
    process.exit(1),
  );
});

// só o loopback: o endereço é fixo e não vem de variável
servidor.listen(porta, "127.0.0.1", () => {
  console.log(`ia-simulada ouvindo em 127.0.0.1:${servidor.address().port}`);
});
