#!/usr/bin/env node
/**
 * Caixa SMTP mínima para provas LOCAIS do Auth (link mágico, confirmação de
 * e-mail) sem enviar nada para fora: grava cada mensagem recebida, crua, em
 * <pasta>/<n>.eml e nunca reenvia nada.
 *   node scripts/caixa-smtp-local.mjs <pasta> [porta=2500] [host=127.0.0.1] [dominio=teste.invalid]
 * Cuidados (é um coletor de teste, não um servidor de e-mail):
 *   - escuta em 127.0.0.1 por padrão; 0.0.0.0 só dentro de um contêiner sem
 *     porta publicada (como em scripts/verificar-cadastro-gotrue.mjs --telefone,
 *     na rede do Supabase local com o nome do SMTP do compose, supabase-mail);
 *   - só aceita destinatário do domínio de teste (RCPT de outro domínio: 550);
 *   - mensagem acima de 1 MB é recusada e a conexão, fechada;
 *   - AUTH é aceito sem conferir (o GoTrue autentica se o SMTP do compose tiver
 *     usuário), porque nada sai daqui.
 */
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pasta = process.argv[2];
const porta = Number(process.argv[3] ?? 2500);
const host = process.argv[4] ?? "127.0.0.1";
const dominio = (process.argv[5] ?? "teste.invalid").toLowerCase();
const LIMITE = 1024 * 1024;
if (!pasta) {
  console.error("uso: node scripts/caixa-smtp-local.mjs <pasta> [porta] [host] [dominio]");
  process.exit(2);
}
mkdirSync(pasta, { recursive: true });
let contador = 0;

createServer((sock) => {
  let buffer = "";
  let emDados = false;
  let authEtapa = 0;
  let destinatarios = 0;
  let mensagem = [];
  let tamanho = 0;
  const responder = (linha) => sock.write(`${linha}\r\n`);
  responder("220 caixa-smtp-local");
  sock.on("data", (parte) => {
    buffer += parte.toString("utf8");
    if (buffer.length + tamanho > LIMITE) {
      responder("552 mensagem grande demais");
      sock.destroy();
      return;
    }
    let fim;
    while ((fim = buffer.indexOf("\r\n")) >= 0) {
      const linha = buffer.slice(0, fim);
      buffer = buffer.slice(fim + 2);
      if (emDados) {
        if (linha === ".") {
          emDados = false;
          contador += 1;
          writeFileSync(join(pasta, `${Date.now()}-${contador}.eml`), mensagem.join("\r\n"));
          mensagem = [];
          tamanho = 0;
          destinatarios = 0;
          responder("250 guardada");
        } else {
          // "dot-stuffing": linha que começa com ".." perde um ponto
          mensagem.push(linha.startsWith("..") ? linha.slice(1) : linha);
          tamanho += linha.length + 2;
        }
        continue;
      }
      // AUTH LOGIN em andamento: usuário e senha em base64, aceitos sem conferir
      if (authEtapa > 0) {
        authEtapa -= 1;
        responder(authEtapa > 0 ? "334 UGFzc3dvcmQ6" : "235 ok");
        continue;
      }
      const comando = linha.slice(0, 4).toUpperCase();
      if (comando === "EHLO") {
        responder("250-caixa-smtp-local");
        responder("250 AUTH PLAIN LOGIN");
      } else if (comando === "HELO") responder("250 caixa-smtp-local");
      else if (comando === "AUTH") {
        if (/^AUTH LOGIN\s*$/i.test(linha)) {
          authEtapa = 2;
          responder("334 VXNlcm5hbWU6");
        } else if (/^AUTH LOGIN /i.test(linha)) {
          authEtapa = 1;
          responder("334 UGFzc3dvcmQ6");
        } else responder("235 ok");
      } else if (comando === "RCPT") {
        // só o domínio de teste: a caixa não vira depósito de qualquer e-mail
        const para = /<([^>]*)>/.exec(linha)?.[1]?.toLowerCase() ?? "";
        if (para.endsWith(`@${dominio}`)) {
          destinatarios += 1;
          responder("250 ok");
        } else responder("550 destinatário fora do domínio de teste");
      } else if (comando === "DATA") {
        if (destinatarios === 0) {
          responder("554 sem destinatário aceito");
          continue;
        }
        emDados = true;
        responder("354 fim com .");
      } else if (comando === "QUIT") {
        responder("221 tchau");
        sock.end();
      } else responder("250 ok");
    }
  });
  sock.on("error", () => {});
}).listen(porta, host, () =>
  console.log(`caixa-smtp-local ouvindo em ${host}:${porta}, gravando em ${pasta}`),
);
