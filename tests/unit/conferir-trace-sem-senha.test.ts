/**
 * O conferidor da prova do trace (scripts/e2e/conferir-trace-sem-senha.mjs): acha
 * a senha em cada forma em que um artefato a guardaria e nunca a imprime; prova
 * sem trace não conta como aprovada.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROTEIRO = join(__dirname, "..", "..", "scripts", "e2e", "conferir-trace-sem-senha.mjs");
const SENHA = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a6978";
const pastas: string[] = [];

function pastaCom(conteudos: Record<string, Buffer | string>) {
  const pasta = mkdtempSync(join(tmpdir(), "conferir-"));
  pastas.push(pasta);
  for (const [nome, conteudo] of Object.entries(conteudos))
    writeFileSync(join(pasta, nome), conteudo);
  return pasta;
}

function conferir(pasta: string) {
  return spawnSync(process.execPath, [ROTEIRO, "SENHA_DA_PROVA", pasta], {
    encoding: "utf8",
    env: { ...process.env, SENHA_DA_PROVA: SENHA },
  });
}

afterEach(() => {
  for (const pasta of pastas.splice(0)) rmSync(pasta, { recursive: true, force: true });
});

describe("conferir-trace-sem-senha", () => {
  it.each([
    ["inteira", `{"value":"${SENHA}"}`],
    ["UTF-16", Buffer.from(`campo ${SENHA}`, "utf16le")],
    ["base64, alinhamento 0", Buffer.from(SENHA).toString("base64")],
    ["base64, alinhamento 1", Buffer.from(`x${SENHA}`).toString("base64")],
    ["base64, alinhamento 2", Buffer.from(`xy${SENHA}`).toString("base64")],
    ["só o começo", `fill("${SENHA.slice(0, 20)}`],
  ])("acha a senha %s, sem imprimi-la", (_forma, conteudo) => {
    const r = conferir(pastaCom({ "0-trace.trace": conteudo }));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("SENHA ENCONTRADA");
    expect(`${r.stdout}${r.stderr}`).not.toContain(SENHA);
    expect(`${r.stdout}${r.stderr}`).not.toContain(SENHA.slice(0, 16));
  });

  it("sem trace.zip a prova está vazia: não passa", () => {
    const r = conferir(pastaCom({ "error-context.md": "nada aqui" }));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("a prova está vazia");
  });

  it("--sem-trace: passa sem trace.zip se nada trouxer a senha; ainda acusa a senha", () => {
    const limpo = spawnSync(
      process.execPath,
      [ROTEIRO, "--sem-trace", "SENHA_DA_PROVA", pastaCom({ "error-context.md": "nada" })],
      { encoding: "utf8", env: { ...process.env, SENHA_DA_PROVA: SENHA } },
    );
    expect(limpo.status).toBe(0);
    const sujo = spawnSync(
      process.execPath,
      [ROTEIRO, "--sem-trace", "SENHA_DA_PROVA", pastaCom({ "index.html": `x ${SENHA} x` })],
      { encoding: "utf8", env: { ...process.env, SENHA_DA_PROVA: SENHA } },
    );
    expect(sujo.status).toBe(1);
    const vazio = spawnSync(
      process.execPath,
      [ROTEIRO, "--sem-trace", "SENHA_DA_PROVA", pastaCom({})],
      { encoding: "utf8", env: { ...process.env, SENHA_DA_PROVA: SENHA } },
    );
    expect(vazio.status).toBe(1);
  });

  it("sem a variável da senha: recusa (saída 2)", () => {
    const r = spawnSync(process.execPath, [ROTEIRO, "NAO_EXISTE", pastaCom({})], {
      encoding: "utf8",
      env: { ...process.env, NAO_EXISTE: "" },
    });
    expect(r.status).toBe(2);
  });
});
