/**
 * A checagem das capturas da homologação antes do artefato público
 * (scripts/e2e/conferir-capturas-publicas.mjs): acha segredo e dado pessoal fora
 * da faixa sintética no texto de cada captura, no registro, no manifest e no
 * índice, e texto escondido nos PNG; o que o próprio código do app traz escrito
 * (exemplos de campo) não conta; nunca imprime o que casou.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import {
  achadosDaPasta,
  enderecosDaMarca,
  exemplosPublicos,
  formaDoDominio,
  publicosDoCodigo,
} from "../../scripts/e2e/conferir-capturas-publicas.mjs";

const RAIZ = join(__dirname, "..", "..");
const ROTEIRO = join(RAIZ, "scripts", "e2e", "conferir-capturas-publicas.mjs");
const SENHA = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a6978";
const TOKEN = "123456789012";
const pastas: string[] = [];

/** Um bloco de PNG (tamanho, tipo, dados e um CRC qualquer: o conferidor não o lê). */
function bloco(tipo: string, dados: Buffer = Buffer.alloc(0)) {
  const tamanho = Buffer.alloc(4);
  tamanho.writeUInt32BE(dados.length);
  return Buffer.concat([tamanho, Buffer.from(tipo, "latin1"), dados, Buffer.alloc(4)]);
}

/** Um PNG mínimo de 1x1, com blocos extras antes do IDAT. */
function png(...extras: Buffer[]) {
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco("IHDR", ihdr),
    ...extras,
    bloco("IDAT", deflateSync(Buffer.from([0, 0]))),
    bloco("IEND"),
  ]);
}

function pastaCom(conteudos: Record<string, Buffer | string>) {
  const pasta = mkdtempSync(join(tmpdir(), "capturas-"));
  pastas.push(pasta);
  for (const [nome, conteudo] of Object.entries(conteudos))
    writeFileSync(join(pasta, nome), conteudo);
  return pasta;
}

/** Exemplos públicos e endereços da marca de uma raiz: lê o src inteiro, então uma vez por raiz. */
const lidosDaRaiz = new Map<string, { publicos: Set<string>; enderecosDaMarca: string[] }>();
function lidoDa(raiz: string) {
  let lido = lidosDaRaiz.get(raiz);
  if (!lido) {
    lido = { publicos: exemplosPublicos(raiz), enderecosDaMarca: enderecosDaMarca(raiz) };
    lidosDaRaiz.set(raiz, lido);
  }
  return lido;
}

/**
 * O que o roteiro conclui sobre a pasta, no mesmo processo (sem subir um node por caso: eram 20 spawns e
 * o arquivo passava de 25 s). As opções são as que o roteiro monta no comando (senhas e token do ambiente,
 * exemplos públicos e endereços da marca lidos da raiz); `status` e `stderr` são os dele. O comando
 * em si, com os códigos de saída e as mensagens, tem os casos de `pelo comando` no fim do arquivo.
 */
function conferir(pasta: string, raiz = RAIZ) {
  const achados = achadosDaPasta(pasta, { senhas: [SENHA], token: TOKEN, ...lidoDa(raiz) });
  return {
    status: achados.length > 0 ? 1 : 0,
    stderr:
      achados.length > 0
        ? "recusado: padrão proibido nas capturas (nada vai subir):\n  " + achados.join("\n  ")
        : "",
  };
}

/** O roteiro como o CI o chama, num node de verdade. */
function conferirPeloComando(pasta: string, raiz = RAIZ, ambiente: Record<string, string> = {}) {
  return spawnSync(process.execPath, [ROTEIRO, pasta, raiz], {
    encoding: "utf8",
    env: { ...process.env, CAPTURAS_SENHA_DONA: SENHA, CAPTURAS_TOKEN: TOKEN, ...ambiente },
  });
}

/** A pasta de uma captura válida, com o texto pedido ao lado da PNG. */
function captura(texto: string) {
  return pastaCom({ "tela--estado--390--light.png": png(), "tela--estado--390--light.txt": texto });
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe("conferir-capturas-publicas", () => {
  it("aprova os dados sintéticos das fixtures e os exemplos escritos no código do app", () => {
    const r = conferir(
      captura(
        [
          `Barbearia Exemplo ${TOKEN}`,
          "Ana Exemplo (61) 90000-0101 · 61900000100 · +55 61 90000-0160 · 90000-0102",
          // 11 dígitos que não são CPF válido nem telefone (um código qualquer)
          "pedido 12345678901",
          "e2e-homolog-dona@exemplo.test · cliente.01@example.test",
          // placeholders que o próprio app traz (src/): públicos no repositório
          "(11) 99999-9999 · 99999-9999 · seu@email.com · 123.456.789-09",
          "R$ 1.234,56 · 21/12/2026 10:30 · 2026-12-21T10:30:00.000Z",
        ].join("\n"),
      ),
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    ["chave da Stripe", "sk_test_abc"],
    ["token JWT", "eyJhbGciOiJIUzI1NiJ9.x"],
    ["domínio real", "http://brizu.com.br/x"],
    ["endereço interno", "http://127.0.0.1:3100"],
    ["e-mail fora de domínio .test", "maria.souza@provedor.com"],
    ["CPF", "CPF 529.982.247-25"],
    ["CPF", "documento 52998224725"],
    ["telefone fora da faixa fictícia", "(21) 98877-6655"],
    ["telefone fora da faixa fictícia", "+55 21 988776655"],
    ["telefone fora da faixa fictícia", "celular 21988776655"],
    ["telefone fora da faixa fictícia", "ligue 98877-6655"],
    ["a senha do e2e", `senha ${SENHA}`],
  ])("recusa %s no texto da captura", (rotulo, texto) => {
    const r = conferir(captura(`Ana Exemplo\n${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`tela--estado--390--light.txt: ${rotulo}`);
    // só o nome do padrão, nunca o que casou
    expect(r.stderr).not.toContain(texto);
  });

  it("aceita o e-mail público de contato da marca, só ele", () => {
    const r = conferir(
      captura(
        "Ana Exemplo\nFale com contato@brizu.com.br.\n(contato@brizu.com.br) <contato@brizu.com.br>\ncontato@brizu.com.br",
      ),
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    "suporte@brizu.com.br",
    "contato@brizu.com.br.evil.example",
    "xcontato@brizu.com.br",
    "écontato@brizu.com.br",
    "contato@brizu.com.brá",
    "contato@brizu.com.br.ção",
    "contato@brizu.com.br_extra",
    "_contato@brizu.com.br",
    "contato@brizu.com.br%41",
    "contato@brizu.com.br.x",
    '"contato@brizu.com.br"@evil.example',
    "<contato@brizu.com.br>@evil.example",
    'maria@"contato@brizu.com.br"',
    "x'contato@brizu.com.br",
    "x(contato@brizu.com.br",
    "contato@brizu.com.br).x",
    "contato@brizu.com.br e http://brizu.com.br/planos",
  ])("o domínio real continua reprovando fora do contato exato: %s", (texto) => {
    const r = conferir(captura(`Ana Exemplo\n${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("tela--estado--390--light.txt: domínio real");
  });

  it("os endereços da marca vêm da constante MARCA e dos caminhos que o código escreve", () => {
    const enderecos = enderecosDaMarca(RAIZ);
    // o domínio é o de src/lib/infra/marca.ts e todo endereço começa nele ou na origem exata
    expect(enderecos).toContain("brizu.com.br");
    expect(enderecos).toContain("brizu.com.br/seu-negocio");
    expect(enderecos).toContain("https://brizu.com.br/horario#t=exemplo");
    // o lembrete de exemplo da home monta `${origem}/app` com a origem da marca
    expect(enderecos).toContain("https://brizu.com.br/app");
    expect(enderecos).toContain("https://brizu.com.br");
    expect(
      enderecos.every((e) => /^(https:\/\/)?brizu\.com\.br(\/|$)/.test(e)),
      "só o domínio da marca, sem subdomínio, outro host ou http",
    ).toBe(true);
  });

  it("aceita a origem exata da marca com os caminhos que o código escreve", () => {
    const r = conferir(
      captura(
        "Ana Exemplo\nPrecisa remarcar ou cancelar? Pelo app: https://brizu.com.br/app, ou responda esta mensagem.\nVer, remarcar ou cancelar seu horário: https://brizu.com.br/horario#t=exemplo\nhttps://brizu.com.br\n(https://brizu.com.br/sou-cliente)",
      ),
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    "https://brizu.com.br.evil.test",
    "https://brizu.com.br.evil.test/app",
    "http://brizu.com.br/app",
    "https://www.brizu.com.br/app",
    "https://xbrizu.com.br/app",
    "https://brizu.com.br:8080/app",
    "https://brizu.com.br/app?token=abc",
    "https://brizu.com.br/horario#t=outro",
    "https://brizu.com.br/app@evil.test",
    "https://brizu.com.br/app.evil.test",
    "xhttps://brizu.com.br/app",
    "https://brizu.com.br/AbC123tokenSemPrefixo",
    "https://brizu.com.br/app/outra",
    "HTTPS://BRIZU.COM.BR/APP",
    "BRIZU.COM.BR/SEU-NEGOCIO",
  ])(
    "a origem com outro esquema, host, porta, caminho, busca ou fragmento reprova: %s",
    (texto) => {
      const r = conferir(captura(`Ana Exemplo\n${texto}`));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(
        "tela--estado--390--light.txt: domínio real (forma da primeira ocorrência: ",
      );
      // a forma mostra esquema e host, nunca o caminho
      expect(r.stderr).not.toContain(texto);
    },
  );

  it.each([
    ["chave da Stripe", "https://brizu.com.br/sk_test_abc123"],
    ["token JWT", "https://brizu.com.br/entrar/eyJhbGciOiJIUzI1NiJ9abc"],
    ["segredo de webhook", "https://brizu.com.br/whsec_abc"],
    ["service_role", "https://brizu.com.br/service_role"],
  ])("a origem da marca não esconde %s no caminho", (rotulo, texto) => {
    const r = conferir(captura(`Ana Exemplo\nPelo app: ${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`tela--estado--390--light.txt: ${rotulo}`);
    expect(r.stderr).toContain("tela--estado--390--light.txt: domínio real");
  });

  it("a recusa do domínio real diz a forma do trecho, com o caminho mascarado", () => {
    expect(formaDoDominio("Pelo app: http://brizu.com.br/app, ou")).toBe("http://brizu.com.br/•••");
    expect(formaDoDominio("veja brizu.com.br.evil.test")).toBe("brizu.com.br.•••.•••");
    // o rótulo antes do domínio (um subdomínio que fosse um token) não aparece
    expect(formaDoDominio("https://tok3n5egredo.brizu.com.br/app")).toBe(
      "https://•••brizu.com.br/•••",
    );
    // outro esquema (que poderia ser um segredo colado) não aparece
    expect(formaDoDominio("segredo123://brizu.com.br/app")).toBe("•••://brizu.com.br/•••");
    expect(formaDoDominio("https://brizu.com.br/app")).toBe("https://brizu.com.br/•••");
    expect(formaDoDominio("nada aqui")).toBeNull();
    const r = conferir(captura("Ana Exemplo\nhttp://brizu.com.br/segredo123"));
    expect(r.stderr).toContain(
      "domínio real (forma da primeira ocorrência: http://brizu.com.br/•••)",
    );
    expect(r.stderr).not.toContain("segredo123");
  });

  it("aceita o domínio da marca e os caminhos de exemplo dele, como as páginas públicas os escrevem", () => {
    const r = conferir(
      captura(
        "Ana Exemplo\nO Brizu (brizu.com.br) é operado pela empresa.\nSeu link curto (brizu.com.br/seu-negocio) leva à sua página.\nDivulgue brizu.com.br/seu-negocio e acompanhe.\nbrizu.com.br/admin/agenda",
      ),
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it.each([
    "brizu.com.br.evil.test",
    "xbrizu.com.br",
    "www.brizu.com.br",
    "api.brizu.com.br",
    "brizu.com.br/seu-negocio-falso",
    "brizu.com.br/caminho-que-o-codigo-nao-escreve",
    "brizu.com.br/sou-cliente?q=outra-busca",
    "http://brizu.com.br",
    "http://brizu.com.br/seu-negocio",
    "brizu.com.br_x",
    "brizu.com.br e brizu.com.br.evil.test",
  ])("um domínio parecido, subdomínio ou outro endereço da marca reprova: %s", (texto) => {
    const r = conferir(captura(`Ana Exemplo\n${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("tela--estado--390--light.txt: domínio real");
  });

  it.each([
    [
      "e-mail que não é o de contato",
      "Fale com suporte@exemplo.com.br",
      "e-mail fora de domínio .test",
    ],
    ["telefone", "Ligue (11) 98765-4329", "telefone fora da faixa fictícia"],
    ["CPF", "CPF 529.982.247-25", "CPF"],
    ["outro domínio real", "Veja supabase.co", "projeto do Supabase"],
  ])("com o domínio da marca ao lado, %s continua reprovando", (_rotulo, texto, padrao) => {
    const r = conferir(captura(`Ana Exemplo\nO Brizu (brizu.com.br).\n${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`tela--estado--390--light.txt: ${padrao}`);
    expect(r.stderr).not.toContain("domínio real");
  });

  it("sem a constante MARCA legível, o domínio da marca volta a reprovar", () => {
    const raiz = mkdtempSync(join(tmpdir(), "raiz-sem-marca-"));
    pastas.push(raiz);
    mkdirSync(join(raiz, "src", "lib", "infra"), { recursive: true });
    mkdirSync(join(raiz, "scripts", "e2e"), { recursive: true });
    writeFileSync(join(raiz, "src", "lib", "infra", "marca.ts"), "export const OUTRA = {};\n");
    writeFileSync(join(raiz, "scripts", "e2e", "exemplos-publicos.json"), '{"valores": []}');
    expect(enderecosDaMarca(raiz)).toEqual([]);
    // sem o arquivo também: nada permitido, sem exceção
    const semArquivo = mkdtempSync(join(tmpdir(), "raiz-sem-arquivo-"));
    pastas.push(semArquivo);
    expect(enderecosDaMarca(semArquivo)).toEqual([]);
    const r = conferir(captura("Ana Exemplo\nO Brizu (brizu.com.br)."), raiz);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("tela--estado--390--light.txt: domínio real");
  });

  it("o código do app só vira exceção no que a checagem recusaria: id de run fica de fora", () => {
    const raiz = mkdtempSync(join(tmpdir(), "raiz-"));
    pastas.push(raiz);
    mkdirSync(join(raiz, "src"));
    writeFileSync(
      join(raiz, "src", "medida.ts"),
      [
        "// medido no CI (runs 50783424532 e 50783423358, workflow de medida)",
        'export const exemplo = "11987654321";',
        'export const documento = "52998224725";',
      ].join("\n"),
    );
    const publicos = publicosDoCodigo(raiz);
    // ids de run do GitHub: 11 dígitos sem forma de CPF válido nem de telefone
    expect(publicos.has("50783424532")).toBe(false);
    expect(publicos.has("50783423358")).toBe(false);
    // um telefone de 11 dígitos e um CPF válido escritos no código continuam exceção
    expect(publicos.has("11987654321")).toBe(true);
    expect(publicos.has("52998224725")).toBe(true);
    // e, fora da lista, um telefone de 11 dígitos continua recusado na captura
    const r = conferir(captura("Ana Exemplo\ncelular 21988776655"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("telefone fora da faixa fictícia");
  });

  it("recusa dado pessoal também no manifest e no índice", () => {
    const pasta = pastaCom({
      "manifest.json": JSON.stringify({ capturas: [{ tela: "maria@provedor.com" }] }),
      "index.html": "<p>(21) 98877-6655</p>",
    });
    const r = conferir(pasta);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("manifest.json: e-mail fora de domínio .test");
    expect(r.stderr).toContain("index.html: telefone fora da faixa fictícia");
  });

  it.each(["tEXt", "zTXt", "iTXt", "eXIf"])("recusa PNG com bloco %s", (tipo) => {
    const r = conferir(pastaCom({ "a--b--390--dark.png": png(bloco(tipo, Buffer.from("x"))) }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`a--b--390--dark.png: bloco ${tipo} no PNG`);
  });

  it("recusa PNG com bytes depois do IEND ou com bloco truncado", () => {
    const anexado = Buffer.concat([png(), Buffer.from("dados escondidos")]);
    // sem o IEND (12 bytes) e com o fim do IDAT cortado: o bloco diz ter mais bytes que o arquivo
    const truncado = png().subarray(0, png().length - 12 - 3);
    const r = conferir(
      pastaCom({ "a--b--390--dark.png": anexado, "c--d--390--dark.png": truncado }),
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("a--b--390--dark.png: bytes depois do IEND no PNG");
    expect(r.stderr).toContain("c--d--390--dark.png: bloco truncado no PNG");
  });

  it("recusa PNG inválido, arquivo de tipo inesperado e subpasta", () => {
    const pasta = pastaCom({ "a--b--390--dark.png": "não é png", "trace.zip": "x" });
    mkdirSync(join(pasta, "sub"));
    const r = conferir(pasta);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("a--b--390--dark.png: PNG inválido");
    expect(r.stderr).toContain("trace.zip: tipo de arquivo inesperado");
    expect(r.stderr).toContain("sub: não é arquivo");
  });
});

describe("conferir-capturas-publicas pelo comando", () => {
  // os únicos casos que sobem node: o que só existe no comando (código de saída, mensagens, uso)
  it("pasta limpa sai 0 e diz que não achou padrão; pasta com segredo sai 1 e lista o achado", () => {
    const limpa = conferirPeloComando(captura("Ana Exemplo"));
    expect(limpa.status).toBe(0);
    expect(limpa.stdout).toContain("nenhum padrão proibido");
    const suja = conferirPeloComando(captura(`Ana Exemplo\n${SENHA}`));
    expect(suja.status).toBe(1);
    expect(suja.stderr).toContain("recusado: padrão proibido nas capturas (nada vai subir):");
    // toda variável CAPTURAS_SENHA_* conta, não só a da dona (o comando as junta; o auxiliar em processo
    // usa uma só)
    const OUTRA = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071";
    const deOutra = conferirPeloComando(captura(`Ana Exemplo\n${OUTRA}`), RAIZ, {
      CAPTURAS_SENHA_PROFISSIONAL: OUTRA,
    });
    expect(deOutra.status).toBe(1);
    expect(deOutra.stderr).toContain(
      "recusado: padrão proibido nas capturas (nada vai subir):\n  ",
    );
  });

  it("sem a pasta ou sem a raiz do repositório, sai 2 (uso errado)", () => {
    expect(
      conferirPeloComando(captura("Ana Exemplo"), join(tmpdir(), "nao-existe-raiz")).status,
    ).toBe(2);
    expect(conferirPeloComando(join(tmpdir(), "nao-existe-pasta")).status).toBe(2);
  });
});
