#!/usr/bin/env node
/**
 * Receptor SMTP mínimo para o e2e (R111): faz o papel do "supabase-mail" do
 * GoTrue LOCAL só durante a rodada, para o teste ler o código que chega no
 * e-mail. Guarda as mensagens na memória; nada vai para fora.
 *
 *   SMTP na porta 2500 (sem AUTH e sem STARTTLS: o GoTrue envia sem login)
 *   HTTP na porta 8025: GET /ultimo?para=<e-mail> -> {"codigo": "123456"} ou 404
 *                       (só do e-mail "Seu acesso ao Brizu", logo após "digite este:")
 *                       GET /modelos/link-magico.html -> o modelo versionado em
 *                       docs/deploy/modelos-email (montado em /modelos), que o
 *                       GoTrue local busca por GOTRUE_MAILER_TEMPLATES_MAGIC_LINK
 *
 * Só em rede local de teste: o executor scripts/e2e/passkeys-banco-local.sh
 * sobe e derruba o contêiner.
 */
import { createServer as criarSmtp } from "node:net";
import { createServer as criarHttp } from "node:http";
import { readFile } from "node:fs/promises";

const MODELOS = new Set(["link-magico.html"]);

const caixas = new Map(); // e-mail -> textos recebidos, mais novo por último

function decodificar(corpo) {
  // quoted-printable (quebra suave e =XX) e base64 das partes de texto
  const qp = corpo
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const partes = [qp];
  for (const m of corpo.matchAll(/\r?\n\r?\n([A-Za-z0-9+/=\r\n]{40,})(?:\r?\n--|$)/g)) {
    try {
      partes.push(Buffer.from(m[1].replace(/\s/g, ""), "base64").toString("utf8"));
    } catch {
      /* não era base64 */
    }
  }
  return partes.join("\n");
}

criarSmtp((s) => {
  let para = [];
  let lendoDados = false;
  let dados = "";
  let buffer = "";
  const responder = (t) => s.write(`${t}\r\n`);
  responder("220 smtp-de-teste");
  s.on("data", (pedaco) => {
    buffer += pedaco.toString("utf8");
    let i;
    while ((i = buffer.indexOf("\r\n")) >= 0) {
      const linha = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (lendoDados) {
        if (linha === ".") {
          lendoDados = false;
          const texto = decodificar(dados);
          for (const p of para) caixas.set(p, [...(caixas.get(p) ?? []), texto]);
          dados = "";
          para = [];
          responder("250 ok");
        } else {
          dados += (linha.startsWith("..") ? linha.slice(1) : linha) + "\r\n";
        }
        continue;
      }
      const cmd = linha.toUpperCase();
      if (cmd.startsWith("EHLO")) responder("250 smtp-de-teste");
      else if (cmd.startsWith("HELO")) responder("250 smtp-de-teste");
      else if (cmd.startsWith("MAIL FROM")) responder("250 ok");
      else if (cmd.startsWith("RCPT TO")) {
        const m = /<([^>]+)>/.exec(linha);
        if (m) para.push(m[1].toLowerCase());
        responder("250 ok");
      } else if (cmd === "DATA") {
        lendoDados = true;
        responder("354 fim com .");
      } else if (cmd === "QUIT") {
        responder("221 tchau");
        s.end();
      } else if (cmd === "RSET" || cmd === "NOOP") responder("250 ok");
      else responder("502 não");
    }
  });
  s.on("error", () => {});
}).listen(2500, "0.0.0.0");

criarHttp(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const modelo = /^\/modelos\/([a-z-]+\.html)$/.exec(url.pathname)?.[1];
  if (modelo && MODELOS.has(modelo)) {
    try {
      const html = await readFile(`/modelos/${modelo}`, "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  if (url.pathname !== "/ultimo") {
    res.writeHead(404).end();
    return;
  }
  const textos = caixas.get((url.searchParams.get("para") ?? "").toLowerCase()) ?? [];
  // só o e-mail do modelo versionado (assunto e frase dele), e o código logo
  // depois da frase: outro e-mail, ou o modelo padrão sem {{ .Token }}, não serve
  const ultimo = textos.at(-1);
  const doModelo = ultimo && /^Subject: Seu acesso ao Brizu\r?$/m.test(ultimo);
  const corpo = doModelo ? ultimo.replace(/<[^>]+>/g, " ") : "";
  const codigo = (/digite este:\s*(\d{6,10})\b/.exec(corpo) ?? [])[1] ?? null;
  if (!codigo) {
    res
      .writeHead(404, { "content-type": "application/json" })
      .end(JSON.stringify({ total: textos.length }));
    return;
  }
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ codigo, total: textos.length }));
}).listen(8025, "0.0.0.0");
