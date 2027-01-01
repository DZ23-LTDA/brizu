// Gera o token de um convite de reivindicação e o hash que o servidor grava, com a MESMA função do
// produto (src/lib/seguranca/hash-de-token.ts): o e2e prova o caminho real, não uma reimplementação.
// Saída: UMA linha, "<token> <hash>", só no stdout. O roteiro a lê por substituição de processo (nunca
// vai ao log) e mascara o token. Rodar com: node --experimental-strip-types --no-warnings.
import { sha256Hex, tokenAleatorioHex } from "../../src/lib/seguranca/hash-de-token.ts";

const token = tokenAleatorioHex();
process.stdout.write(`${token} ${await sha256Hex(token)}\n`);
