#!/usr/bin/env node
/**
 * Reprova segredo em arquivo versionado. Sai com 1 e diz arquivo:linha e o nome do padrão, nunca o valor:
 * o log do CI é público. Uso, na raiz do repositório: node scripts/ci/varrer-segredos.mjs
 */
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

/** O `role` do corpo do JWT: a chave anônima é pública, a de serviço passa por cima do RLS. */
function ehDeServico(jwt) {
  try {
    return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url")).role === "service_role";
  } catch {
    return false;
  }
}

const PADROES = [
  { nome: "chave de produção da Stripe (sk_live_)", regex: /sk_live_[A-Za-z0-9]{16,}/g },
  { nome: "chave restrita da Stripe (rk_live_)", regex: /rk_live_[A-Za-z0-9]{16,}/g },
  { nome: "segredo de webhook (whsec_)", regex: /whsec_[A-Za-z0-9+/]{24,}/g },
  { nome: "token do GitHub", regex: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/g },
  { nome: "chave de acesso da AWS (AKIA, ASIA)", regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    // o valor não tem prefixo: só o nome da variável o denuncia
    nome: "chave secreta da AWS (aws_secret_access_key)",
    regex: /aws_secret_access_key["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}/gi,
  },
  { nome: "chave do Resend (re_)", regex: /\bre_([A-Za-z0-9]{8}_)?[A-Za-z0-9]{20,}/g },
  { nome: "token da Meta (EAA)", regex: /\bEAA[A-Za-z0-9]{40,}/g },
  { nome: "chave de API do Google (AIza)", regex: /\bAIza[\w-]{35}/g },
  { nome: "segredo de cliente do Google (GOCSPX-)", regex: /\bGOCSPX-[\w-]{20,}/g },
  {
    nome: "chave de serviço de IA (sk-, gsk_)",
    regex: /\b(sk-(proj|svcacct|ant)-[\w-]{32,}|(sk-|gsk_)[A-Za-z0-9]{32,})/g,
  },
  { nome: "bloco de chave privada", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/g },
  { nome: "chave secreta do Supabase (sb_secret_)", regex: /sb_secret_[\w-]{16,}/g },
  {
    nome: "JWT service_role",
    regex: /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g,
    vale: ehDeServico,
  },
];

const CHAVE_PELO_NOME = /\.(jks|keystore|p8|p12|pfx)$/i;

/** Exemplo público ou dado de teste. Vale só para o par arquivo e padrão. */
const EXCECOES = [
  {
    // vetor de teste publicado pela especificação Standard Webhooks
    arquivo: "tests/unit/auth-sms-hook.test.ts",
    padrao: "segredo de webhook (whsec_)",
  },
  {
    // chaves inventadas, para provar que /health não as devolve
    arquivo: "tests/unit/public-health-separation.test.ts",
    padrao: "chave secreta do Supabase (sb_secret_)",
  },
];

/** O nome do arquivo também vai para o log. */
function semSegredo(arquivo) {
  return PADROES.reduce((nome, { regex }) => nome.replace(regex, "***"), arquivo);
}

function achados(arquivo, texto) {
  return PADROES.filter(
    ({ nome }) => !EXCECOES.some((e) => e.arquivo === arquivo && e.padrao === nome),
  ).flatMap(({ nome, regex, vale = () => true }) =>
    [...texto.matchAll(regex)]
      .filter(([valor]) => vale(valor))
      .map(
        ({ index }) => `${semSegredo(arquivo)}:${texto.slice(0, index).split("\n").length} ${nome}`,
      ),
  );
}

function versionados(raiz) {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: raiz,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

/** Do link simbólico, o repositório guarda o texto do destino: o arquivo apontado não é lido. */
function conteudo(caminho) {
  const info = lstatSync(caminho, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) return readlinkSync(caminho);
  // sem os bytes nulos, o texto em UTF-16 também é lido
  return info?.isFile() ? readFileSync(caminho, "latin1").replaceAll("\0", "") : "";
}

const raiz = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const arquivos = versionados(raiz);
const problemas = arquivos.flatMap((arquivo) => [
  // chave binária não tem texto para reconhecer: reprova pelo nome
  ...(CHAVE_PELO_NOME.test(arquivo)
    ? [`${semSegredo(arquivo)}:1 arquivo de chave ou keystore`]
    : []),
  ...achados(arquivo, conteudo(join(raiz, arquivo))),
]);

if (problemas.length) {
  console.error(`Segredo em arquivo versionado:\n- ${problemas.join("\n- ")}`);
  console.error(
    "Tire o valor do repositório e troque a chave: o que foi enviado conta como vazado.",
  );
  // sem process.exit: num pipe, ele pode cortar a lista antes de ela sair
  process.exitCode = 1;
} else {
  console.log(`ok: ${arquivos.length} arquivos versionados sem segredo conhecido`);
}
