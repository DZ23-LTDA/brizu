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

function conferir(pasta: string, raiz = RAIZ) {
  return spawnSync(process.execPath, [ROTEIRO, pasta, raiz], {
    encoding: "utf8",
    env: { ...process.env, CAPTURAS_SENHA_DONA: SENHA, CAPTURAS_TOKEN: TOKEN },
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
    ["domínio real", "https://brizu.com.br/x"],
    ["endereço interno", "http://127.0.0.1:3100"],
    ["e-mail fora de domínio .test", "maria.souza@provedor.com"],
    ["CPF", "CPF 529.982.247-25"],
    ["CPF", "documento 52998224725"],
    ["telefone fora da faixa fictícia", "(21) 98877-6655"],
    ["telefone fora da faixa fictícia", "+55 21 988776655"],
    ["telefone fora da faixa fictícia", "ligue 98877-6655"],
    ["a senha do e2e", `senha ${SENHA}`],
  ])("recusa %s no texto da captura", (rotulo, texto) => {
    const r = conferir(captura(`Ana Exemplo\n${texto}`));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`tela--estado--390--light.txt: ${rotulo}`);
    // só o nome do padrão, nunca o que casou
    expect(r.stderr).not.toContain(texto);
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

  it("sem a pasta ou sem a raiz do repositório, sai 2 (uso errado)", () => {
    expect(conferir(captura("Ana Exemplo"), join(tmpdir(), "nao-existe-raiz")).status).toBe(2);
    expect(conferir(join(tmpdir(), "nao-existe-pasta")).status).toBe(2);
  });
});
