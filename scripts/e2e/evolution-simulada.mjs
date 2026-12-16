#!/usr/bin/env node
/**
 * Evolution simulada para o e2e (só loopback, sem dependências).
 *
 * Responde o mínimo que o app usa na entrega de mídia da fila de Atendimento:
 *   GET  /health                       prontidão (sem chave)
 *   GET  /instance/connectionState/:i  instância "open"
 *   POST /message/sendMedia/:i         baixa o arquivo da URL assinada, grava um
 *                                      registro e devolve { key: { id } }
 *   POST /message/sendText/:i          grava um registro do texto (confirmação e
 *                                      lembretes do agendamento) e devolve { key: { id } }
 * Toda chamada sem `apikey` igual a EVOLUTION_API_KEY recebe 401. Cada envio é
 * uma linha JSON no arquivo de EVOLUTION_SIMULADA_LOG: instância, destino, tipo,
 * nome, tipo MIME, tamanho e sha256 dos bytes que chegaram (o e2e confere com o
 * arquivo que anexou). Não guarda a URL assinada nem o conteúdo da mídia. No
 * texto, guarda o texto (tipo "texto"): é a mensagem que o e2e da confirmação
 * confere, montada só com dados da fixture.
 *
 * Variáveis: EVOLUTION_API_KEY (obrigatória), EVOLUTION_SIMULADA_LOG (obrigatória),
 * EVOLUTION_SIMULADA_PORTA (padrão 4010).
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const chave = process.env.EVOLUTION_API_KEY ?? "";
const arquivoDeLog = process.env.EVOLUTION_SIMULADA_LOG ?? "";
const porta = Number(process.env.EVOLUTION_SIMULADA_PORTA ?? 4010);
if (!chave || !arquivoDeLog) {
  console.error("EVOLUTION_API_KEY e EVOLUTION_SIMULADA_LOG são obrigatórias");
  process.exit(2);
}

const LIMITE_CORPO = 64 * 1024;
const LIMITE_ARQUIVO = 16 * 1024 * 1024;
const TIMEOUT_DOWNLOAD_MS = 15_000;

function chaveConfere(recebida) {
  const a = Buffer.from(recebida ?? "");
  const b = Buffer.from(chave);
  return a.length === b.length && timingSafeEqual(a, b);
}

function responder(res, status, corpo) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(corpo));
}

/** Lê o corpo até LIMITE_CORPO. Passou do limite, rejeita e para de guardar bytes (a resposta 400 sai normal). */
function lerCorpo(req) {
  return new Promise((ok, falha) => {
    let total = 0;
    let estourou = false;
    const pedacos = [];
    req.on("data", (p) => {
      if (estourou) return;
      total += p.length;
      if (total > LIMITE_CORPO) {
        estourou = true;
        pedacos.length = 0;
        falha(new Error("corpo grande demais"));
        return;
      }
      pedacos.push(p);
    });
    req.on("end", () => (estourou ? undefined : ok(Buffer.concat(pedacos).toString("utf8"))));
    req.on("error", falha);
  });
}

/** Só http(s) para 127.0.0.1 ou localhost: o storage local do job. */
function ehLoopback(texto) {
  try {
    const u = new URL(texto);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

/** Lê o arquivo contando os bytes durante o stream: passou do limite, aborta. */
async function baixarArquivo(url) {
  const controle = new AbortController();
  const relogio = setTimeout(() => controle.abort(), TIMEOUT_DOWNLOAD_MS);
  try {
    // redirecionamento recusado: o destino tem de ser o que foi pedido, em loopback
    const resposta = await fetch(url, { signal: controle.signal, redirect: "error" });
    if (!resposta.ok) throw new Error(`download ${resposta.status}`);
    const declarado = Number(resposta.headers.get("content-length") ?? 0);
    if (declarado > LIMITE_ARQUIVO) {
      controle.abort();
      throw new Error("arquivo grande demais");
    }
    const pedacos = [];
    let total = 0;
    for await (const pedaco of resposta.body) {
      total += pedaco.length;
      if (total > LIMITE_ARQUIVO) {
        controle.abort();
        throw new Error("arquivo grande demais");
      }
      pedacos.push(Buffer.from(pedaco));
    }
    return Buffer.concat(pedacos);
  } finally {
    clearTimeout(relogio);
  }
}

/** Nome de rota decodificado; percentual malformado vira null (400), nunca exceção. */
function decodificar(texto) {
  try {
    return decodeURIComponent(texto);
  } catch {
    return null;
  }
}

async function tratar(req, res) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }
  if (!chaveConfere(req.headers.apikey)) return responder(res, 401, { error: "unauthorized" });

  const conexao = url.pathname.match(/^\/instance\/connectionState\/([^/]+)$/);
  if (req.method === "GET" && conexao) {
    const instancia = decodificar(conexao[1]);
    if (instancia === null) return responder(res, 400, { error: "instância malformada" });
    return responder(res, 200, { instance: { instanceName: instancia, state: "open" } });
  }

  const envio = url.pathname.match(/^\/message\/sendMedia\/([^/]+)$/);
  if (req.method === "POST" && envio) {
    const instancia = decodificar(envio[1]);
    if (instancia === null) return responder(res, 400, { error: "instância malformada" });
    let corpo;
    try {
      corpo = JSON.parse(await lerCorpo(req));
    } catch {
      return responder(res, 400, { error: "corpo inválido" });
    }
    const tipos = ["image", "video", "document"];
    if (
      !corpo ||
      typeof corpo !== "object" ||
      typeof corpo.number !== "string" ||
      !tipos.includes(corpo.mediatype) ||
      typeof corpo.media !== "string"
    ) {
      return responder(res, 400, { error: "envio incompleto" });
    }
    // a mídia só vem do próprio storage do job (loopback): nada de outro destino
    if (!ehLoopback(corpo.media)) {
      return responder(res, 400, { error: "mídia fora do loopback do job" });
    }
    let bytes;
    try {
      bytes = await baixarArquivo(corpo.media);
    } catch (erro) {
      return responder(res, 502, { error: `não consegui baixar: ${erro.message}` });
    }
    const registro = {
      em: new Date().toISOString(),
      instancia,
      numero: corpo.number,
      tipo: corpo.mediatype,
      nome: corpo.fileName ?? null,
      mime: corpo.mimetype ?? null,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    appendFileSync(arquivoDeLog, JSON.stringify(registro) + "\n");
    return responder(res, 201, { key: { id: `SIM-${randomUUID()}` }, status: "PENDING" });
  }

  const texto = url.pathname.match(/^\/message\/sendText\/([^/]+)$/);
  if (req.method === "POST" && texto) {
    const instancia = decodificar(texto[1]);
    if (instancia === null) return responder(res, 400, { error: "instância malformada" });
    let corpo;
    try {
      corpo = JSON.parse(await lerCorpo(req));
    } catch {
      return responder(res, 400, { error: "corpo inválido" });
    }
    if (
      !corpo ||
      typeof corpo !== "object" ||
      typeof corpo.number !== "string" ||
      typeof corpo.text !== "string"
    ) {
      return responder(res, 400, { error: "envio incompleto" });
    }
    const registro = {
      em: new Date().toISOString(),
      instancia,
      numero: corpo.number,
      tipo: "texto",
      texto: corpo.text,
    };
    appendFileSync(arquivoDeLog, JSON.stringify(registro) + "\n");
    return responder(res, 201, { key: { id: `SIM-${randomUUID()}` }, status: "PENDING" });
  }

  return responder(res, 404, { error: "não simulado" });
}

const servidor = createServer((req, res) => {
  // nenhuma rejeição escapa: um erro vira 500 e uma linha no stderr do job
  tratar(req, res).catch((erro) => {
    console.error("evolution simulada: erro ao tratar requisição:", erro?.message ?? erro);
    if (!res.headersSent) responder(res, 500, { error: "erro interno do simulador" });
    else res.end();
  });
});

servidor.listen(porta, "127.0.0.1", () => {
  console.log(`evolution simulada em 127.0.0.1:${porta}`);
});
