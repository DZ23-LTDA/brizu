#!/usr/bin/env node
/**
 * A checagem de segredo e de dado pessoal das capturas da homologação, antes de
 * o artefato subir (o repositório é público: qualquer conta baixa o artefato).
 *
 *   CAPTURAS_SENHA_DONA=... CAPTURAS_TOKEN=... \
 *     node scripts/e2e/conferir-capturas-publicas.mjs <pasta> <raiz do repositório>
 *
 * Lê TODO arquivo da pasta:
 *   - texto (.txt, .json, .jsonl, .html: o texto visível de cada captura, o
 *     registro, o manifest e o índice): chave da Stripe, JWT, segredo de webhook,
 *     service_role, o domínio real, o projeto do Supabase, endereço interno, as
 *     senhas do e2e (toda variável CAPTURAS_SENHA_*) e dado pessoal fora da faixa
 *     sintética: e-mail fora de um domínio .test (reservado), CPF (com máscara, ou
 *     11 dígitos com dígito verificador válido), ou telefone fora da faixa fictícia
 *     das fixtures (61 9 0000-XXXX; sem DDD, 9 0000-XXXX). Fora da faixa, só passa o
 *     que está na lista explícita scripts/e2e/exemplos-publicos.json: o que o código
 *     do app traz escrito (exemplos de campo como "(11) 99999-9999" ou
 *     "seu@email.com"), já público no repositório e conferido um a um
 *     (tests/unit/exemplos-publicos.test.ts mantém a lista igual ao código);
 *   - PNG: assinatura válida e nenhum bloco de texto ou EXIF (tEXt, zTXt, iTXt,
 *     eXIf), que levaria texto ou localização fora dos pixels;
 *   - qualquer outro tipo de arquivo é recusado (a pasta só leva o que se conhece).
 * O domínio real reprova em qualquer forma, com duas exceções exatas: o e-mail
 * público de contato da marca (EMAILS_DA_MARCA_PERMITIDOS) e os endereços públicos
 * da marca que o próprio app escreve nas páginas, cada um como palavra inteira: o
 * domínio de MARCA (src/lib/infra/marca.ts) e os caminhos fixos que o código monta com
 * ele ou com a origem (enderecosDaMarca, como brizu.com.br/seu-negocio e
 * https://brizu.com.br/app), só esses literais exatos. Outro
 * endereço @brizu.com.br, um subdomínio, um domínio parecido ou outro caminho
 * continuam reprovando.
 * O texto dos pixels é conferido pelo texto visível gravado ao lado de cada PNG
 * (tests/e2e/support/capturas.ts). Limite conhecido: os pixels de uma imagem
 * servida pelo próprio app não são inspecionados. Hoje nenhuma fixture grava foto
 * e o spec reprova imagem de outra origem; se uma fixture passar a ter foto, entra
 * aqui uma lista de imagens permitidas. Imprime só o arquivo e o NOME do padrão, nunca
 * o que casou; no domínio real, também a FORMA do que sobrou (esquema e host, com o
 * caminho mascarado: formaDoDominio). Sai 0 sem achados, 1 com achados, 2 com uso errado.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const PROIBIDOS = [
  ["chave da Stripe", /\b[sr]k_(live|test)_/],
  ["token JWT", /\beyJ[A-Za-z0-9_-]{10,}/],
  ["segredo de webhook", /\bwhsec_/],
  ["service_role", /service_role/i],
  ["domínio real", /brizu\.com\.br/i],
  ["projeto do Supabase", /supabase\.co\b/i],
  ["endereço interno", /\b(127\.0\.0\.1|localhost|host\.docker\.internal)\b|:54321\b/i],
];
// o único endereço da marca que pode aparecer: o contato público, exato e como
// palavra inteira (separada por espaço ou na borda da linha), com no máximo uma
// abertura antes ( ( [ < " ' « “ ) e um fechamento e uma pontuação depois. Qualquer
// outro caractere colado (letra, acento, apóstrofo, _, %, -, @, um domínio a mais)
// deixa o domínio à vista e reprova
const EMAILS_DA_MARCA_PERMITIDOS =
  /(?<=(?:^|\s)[(\[<"'«“]?)contato@brizu\.com\.br(?=[)\]>"'»”]?[.,;:!?]?(?:$|\s))/gimu;
// o literal escapado para uma expressão regular
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// as mesmas bordas do e-mail de contato: palavra inteira, com uma abertura antes e um
// fechamento e uma pontuação depois, no máximo; com a grafia exata do código (sem
// ignorar maiúsculas: BRIZU.COM.BR/SEU-NEGOCIO não é o literal)
const comoPalavra = (alternativas) =>
  new RegExp(
    `(?<=(?:^|\\s)[(\\[<"'«“]?)(?:${alternativas})(?=[)\\]>"'»”]?[.,;:!?]?(?:$|\\s))`,
    "gmu",
  );
const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g;
const CPF = /(?<![\w.])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w])/;
// celular ou fixo brasileiro, com ou sem +55, DDD, parênteses e separadores
const TELEFONE = /(?<![\w+])(?:\+?55[\s-]?)?\(?[1-9]{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}(?![\w])/g;
// celular sem DDD (9 dígitos, com separador no meio), procurado no que sobra
// depois de tirar os telefones com DDD
const TELEFONE_SEM_DDD = /(?<![\w+()-])9\s?\d{4}[-\s]\d{4}(?![\w-])/g;
// CPF sem máscara: 11 dígitos soltos (o dígito verificador separa de outros números)
const CPF_SEM_MASCARA = /(?<![\w.+])\d{11}(?![\w])/g;
// a faixa fictícia das fixtures: 61 9 0000-XXXX (61900000000 a 61900009999)
const FAIXA_FICTICIA = /^6190000\d{4}$/;
const FAIXA_FICTICIA_SEM_DDD = /^90000\d{4}$/;
const PNG_ASSINATURA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BLOCOS_PROIBIDOS = new Set(["tEXt", "zTXt", "iTXt", "eXIf"]);

const normalizarTelefone = (t) => t.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
const normalizarEmail = (e) => e.toLowerCase();
const semTelefonesComDdd = (texto) => texto.replace(TELEFONE, (m) => " ".repeat(m.length));

/** CPF com dígitos verificadores válidos (e não uma sequência repetida). */
export function cpfValido(digitos) {
  if (!/^\d{11}$/.test(digitos) || /^(\d)\1{10}$/.test(digitos)) return false;
  const dv = (n) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(digitos[i]) * (n + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return dv(9) === Number(digitos[9]) && dv(10) === Number(digitos[10]);
}

/**
 * O que o código do app (src/ e public/, as duas pastas de onde sai o que o app
 * mostra além do banco) traz escrito e casaria como dado pessoal: e-mails, telefones
 * e CPFs normalizados (sem máscara, só os de dígito verificador válido, os únicos que
 * a checagem recusa). Já é público (repositório aberto).
 */
export function publicosDoCodigo(raiz) {
  const permitidos = new Set();
  const visitar = (pasta) => {
    for (const nome of readdirSync(pasta)) {
      const caminho = join(pasta, nome);
      if (statSync(caminho).isDirectory()) visitar(caminho);
      else if (/\.(tsx?|jsx?|json|md|html|css)$/.test(nome)) {
        const texto = readFileSync(caminho, "utf8");
        for (const m of texto.matchAll(EMAIL)) permitidos.add(normalizarEmail(m[0]));
        for (const m of texto.matchAll(TELEFONE)) {
          const digitos = normalizarTelefone(m[0]);
          permitidos.add(digitos);
          // o mesmo número sem o DDD (a tela pode mostrar só o celular)
          permitidos.add(digitos.slice(2));
        }
        for (const m of semTelefonesComDdd(texto).matchAll(TELEFONE_SEM_DDD))
          permitidos.add(m[0].replace(/\D/g, ""));
        // 11 dígitos soltos só entram se forem CPF válido: é só isso que a checagem das
        // capturas recusa como CPF sem máscara. Um id de run do GitHub ou outro código
        // num comentário não vira exceção (e um telefone de 11 dígitos entra acima,
        // pelo padrão de telefone)
        for (const m of texto.matchAll(CPF_SEM_MASCARA)) if (cpfValido(m[0])) permitidos.add(m[0]);
        for (const m of texto.matchAll(new RegExp(CPF.source, "g"))) permitidos.add(m[0]);
      }
    }
  };
  visitar(join(raiz, "src"));
  if (statSync(join(raiz, "public"), { throwIfNoEntry: false })?.isDirectory())
    visitar(join(raiz, "public"));
  return permitidos;
}

/** O domínio e a origem de MARCA (src/lib/infra/marca.ts), ou null sem MARCA legível. */
function lerMarca(raiz) {
  const arquivo = join(raiz, "src", "lib", "infra", "marca.ts");
  if (!statSync(arquivo, { throwIfNoEntry: false })?.isFile()) return null;
  // CRLF (checkout no Windows) não muda a leitura
  const marca = readFileSync(arquivo, "utf8").replace(/\r\n/g, "\n");
  const bloco = marca.match(/export const MARCA = \{([\s\S]*?)\n\}(?: as const)?;/)?.[1] ?? "";
  const dominio = bloco.match(/^\s*dominio: "([^"]+)",$/m)?.[1];
  if (!dominio || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dominio)) return null;
  // a origem só conta se for exatamente https:// + o domínio
  const origem = bloco.match(/^\s*origem: "([^"]+)",$/m)?.[1];
  return { dominio, origem: origem === `https://${dominio}` ? origem : null };
}

/**
 * Os endereços públicos da marca que o app escreve no texto das páginas, como
 * literais exatos (nada de caminho livre):
 *   - o domínio e a origem lidos da constante MARCA (src/lib/infra/marca.ts, não
 *     escritos de novo aqui; a origem só se for https:// + o domínio);
 *   - para cada uso `${MARCA.dominio}<caminho>` em src/, o domínio com o caminho fixo
 *     logo depois (letras, dígitos, / ? = # _ -), como brizu.com.br/seu-negocio;
 *   - para cada uso `${MARCA.origem}<caminho>` ou `${origem}<caminho>` em src/, a
 *     origem com o caminho fixo, como https://brizu.com.br/app (o lembrete de exemplo
 *     da home monta `${origem}/app` com a origem da marca).
 * Sem MARCA legível, nada é permitido.
 */
export function enderecosDaMarca(raiz) {
  const marca = lerMarca(raiz);
  if (!marca) return [];
  const bases = { dominio: marca.dominio, origem: marca.origem };
  const enderecos = new Set([marca.dominio]);
  if (marca.origem) enderecos.add(marca.origem);
  const visitar = (pasta) => {
    for (const nome of readdirSync(pasta)) {
      const caminho = join(pasta, nome);
      if (statSync(caminho).isDirectory()) visitar(caminho);
      else if (/\.(tsx?|jsx?)$/.test(nome)) {
        const texto = readFileSync(caminho, "utf8");
        for (const m of texto.matchAll(
          /\$\{(MARCA\.dominio|MARCA\.origem|origem)\}([A-Za-z0-9/?=#_-]+)/g,
        )) {
          const base = m[1] === "MARCA.dominio" ? bases.dominio : bases.origem;
          if (base) enderecos.add(base + m[2]);
        }
      }
    }
  };
  visitar(join(raiz, "src"));
  // os mais longos primeiro: a alternativa curta não come o começo da longa
  return [...enderecos].sort((a, b) => b.length - a.length);
}

/** A lista explícita dos exemplos públicos (scripts/e2e/exemplos-publicos.json). */
export function exemplosPublicos(raiz) {
  const lista = JSON.parse(
    readFileSync(join(raiz, "scripts", "e2e", "exemplos-publicos.json"), "utf8"),
  );
  return new Set(lista.valores);
}

/** Os achados (arquivo: padrão) de um texto. */
export function achadosDoTexto(
  nome,
  texto,
  { senhas = [], token = "", publicos = new Set(), enderecosDaMarca = [] } = {},
) {
  const achados = [];
  let semContatoDaMarca = texto.replace(EMAILS_DA_MARCA_PERMITIDOS, " ");
  // só os literais exatos que o código escreve, como palavra inteira
  if (enderecosDaMarca.length > 0)
    semContatoDaMarca = semContatoDaMarca.replace(
      comoPalavra(enderecosDaMarca.map(literal).join("|")),
      " ",
    );
  for (const [rotulo, re] of PROIBIDOS) {
    if (!re.test(semContatoDaMarca)) continue;
    // o domínio real diz a forma da primeira ocorrência que sobrou (o esquema à vista,
    // o resto mascarado): o suficiente para achar a origem sem expor o endereço
    const forma = rotulo === "domínio real" ? formaDoDominio(semContatoDaMarca) : null;
    achados.push(`${nome}: ${rotulo}${forma ? ` (forma da primeira ocorrência: ${forma})` : ""}`);
  }
  for (const senha of senhas)
    if (senha && texto.includes(senha)) achados.push(`${nome}: a senha do e2e`);
  for (const m of texto.matchAll(EMAIL)) {
    if (!/(^|\.)[a-z0-9-]+\.test$/i.test(m[1]) && !publicos.has(normalizarEmail(m[0]))) {
      achados.push(`${nome}: e-mail fora de domínio .test`);
      break;
    }
  }
  const cpfs = [
    ...[...texto.matchAll(new RegExp(CPF.source, "g"))].map((m) => m[0]),
    ...[...texto.matchAll(CPF_SEM_MASCARA)]
      .map((m) => m[0])
      .filter((d) => cpfValido(d) && !FAIXA_FICTICIA.test(d)),
  ];
  if (cpfs.some((c) => !publicos.has(c))) achados.push(`${nome}: CPF`);
  // o token da execução (12 hexadecimais) pode sair só com dígitos: fora da busca
  const semToken = token ? texto.split(token).join(" ") : texto;
  const foraDaFaixa =
    [...semToken.matchAll(TELEFONE)].some((m) => {
      const digitos = normalizarTelefone(m[0]);
      return !FAIXA_FICTICIA.test(digitos) && !publicos.has(digitos);
    }) ||
    [...semTelefonesComDdd(semToken).matchAll(TELEFONE_SEM_DDD)].some((m) => {
      const digitos = m[0].replace(/\D/g, "");
      return !FAIXA_FICTICIA_SEM_DDD.test(digitos) && !publicos.has(digitos);
    });
  if (foraDaFaixa) achados.push(`${nome}: telefone fora da faixa fictícia`);
  return achados;
}

/**
 * A forma do primeiro domínio real que sobrou, sem nada que possa ser segredo: o
 * esquema se for http ou https (outro vira "•••://"), o que vem antes de brizu.com.br no host (subdomínio, letra colada)
 * como "•••", e cada trecho do caminho, da busca ou do fragmento também como "•••"
 * (tamanho fixo), com os separadores. "http://brizu.com.br/app" vira
 * "http://brizu.com.br/•••"; "https://x.brizu.com.br/a/b" vira "https://•••brizu.com.br/•••/•••".
 */
export function formaDoDominio(texto) {
  const m = texto.match(
    /(?:\b[a-z][a-z0-9+.-]*:\/\/)?[\w.-]*brizu\.com\.br(?:[^\s"'<>)\],;]{0,60})/i,
  );
  if (!m) return null;
  const [host, esquema = "", prefixo] = m[0].match(
    /^([a-z][a-z0-9+.-]*:\/\/)?([\w.-]*)brizu\.com\.br/i,
  );
  // só http e https aparecem: outro esquema pode ser um segredo colado
  const esquemaVisivel = !esquema ? "" : /^https?:\/\/$/i.test(esquema) ? esquema : "•••://";
  const resto = m[0].slice(host.length).replace(/[^/?#=&.@:-]+/g, "•••");
  return `${esquemaVisivel}${prefixo ? "•••" : ""}brizu.com.br${resto}`;
}

/** Os achados de um PNG: assinatura e blocos de texto ou EXIF. */
export function achadosDoPng(nome, bytes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_ASSINATURA))
    return [`${nome}: PNG inválido`];
  const achados = [];
  let i = 8;
  while (i + 8 <= bytes.length) {
    const tamanho = bytes.readUInt32BE(i);
    const tipo = bytes.toString("latin1", i + 4, i + 8);
    if (i + 12 + tamanho > bytes.length) return [...achados, `${nome}: bloco truncado no PNG`];
    if (BLOCOS_PROIBIDOS.has(tipo)) achados.push(`${nome}: bloco ${tipo} no PNG`);
    i += 12 + tamanho;
    // o IEND fecha o arquivo: nada pode vir depois dele (bytes anexados subiriam juntos)
    if (tipo === "IEND")
      return i === bytes.length ? achados : [...achados, `${nome}: bytes depois do IEND no PNG`];
  }
  return [...achados, `${nome}: PNG sem IEND`];
}

/** Todos os achados da pasta (sem subpastas: a pasta das capturas é plana). */
export function achadosDaPasta(pasta, opcoes = {}) {
  const achados = [];
  for (const nome of readdirSync(pasta).sort()) {
    const caminho = join(pasta, nome);
    if (!statSync(caminho).isFile()) {
      achados.push(`${nome}: não é arquivo`);
    } else if (/\.png$/.test(nome)) {
      achados.push(...achadosDoPng(nome, readFileSync(caminho)));
    } else if (/\.(txt|json|jsonl|html)$/.test(nome)) {
      achados.push(...achadosDoTexto(nome, readFileSync(caminho, "utf8"), opcoes));
    } else {
      achados.push(`${nome}: tipo de arquivo inesperado`);
    }
  }
  return achados;
}

const executado = process.argv[1] && /conferir-capturas-publicas\.mjs$/.test(process.argv[1]);
if (executado) {
  const [pasta, raiz] = process.argv.slice(2);
  const existe = (p) => Boolean(p && statSync(p, { throwIfNoEntry: false }));
  if (process.argv.length !== 4 || !existe(pasta) || !existe(raiz && join(raiz, "src"))) {
    console.error(
      "uso: node scripts/e2e/conferir-capturas-publicas.mjs <pasta das capturas> <raiz do repositório>",
    );
    process.exit(2);
  }
  const senhas = Object.entries(process.env)
    .filter(([chave]) => chave.startsWith("CAPTURAS_SENHA_"))
    .map(([, valor]) => valor ?? "");
  const achados = achadosDaPasta(pasta, {
    senhas,
    token: process.env.CAPTURAS_TOKEN ?? "",
    publicos: exemplosPublicos(raiz),
    enderecosDaMarca: enderecosDaMarca(raiz),
  });
  if (achados.length > 0) {
    console.error(
      "recusado: padrão proibido nas capturas (nada vai subir):\n  " + achados.join("\n  "),
    );
    process.exit(1);
  }
  console.log("checagem de segredo e de dado pessoal das capturas: nenhum padrão proibido");
}
