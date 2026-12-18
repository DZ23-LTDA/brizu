import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Trava contra o defeito achado na F26 (2026-12-09): um roteiro .sh armava o
 * trap de limpeza com rm -rf "${TMP:-}" e só depois fazia TMP=$(mktemp -d). No
 * Git Bash do Windows TMP vem do ambiente (a pasta temporária do usuário): uma
 * saída antecipada entre o trap e o mktemp apagaria essa pasta.
 *
 * Regra, para toda variável apagada com rm recursivo (-r, -R, --recursive):
 * - ganha valor no PRÓPRIO roteiro (VAR=... no início da linha) antes da linha
 *   que pode disparar o rm: o trap ou a chamada que alcança a função onde ele
 *   está, seguindo funções que chamam funções (qualquer menção ao nome conta
 *   como chamada: na dúvida, vale a mais cedo);
 * - TODA atribuição dela é vazia ou vem de mktemp (nunca de outra variável);
 * - nunca é um nome que o ambiente traz (TEMP, TMPDIR, HOME...).
 * TMP em si não é proibido: dezenas de roteiros fazem TMP=$(mktemp -d) antes do
 * trap, o que é seguro; o que a regra pega é a atribuição tardia ou perigosa.
 */
const RAIZES = ["tests/sql", "scripts"];
const DO_AMBIENTE = new Set([
  "TEMP",
  "TMPDIR",
  "HOME",
  "PWD",
  "OLDPWD",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
]);
const VALOR_SEGURO = /^(""|''|"?\$\(mktemp(\s[^)]*)?\)"?)\s*(;.*)?$/;

function roteiros(pasta: string): string[] {
  if (!existsSync(pasta)) return [];
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const p = join(pasta, e.name).replace(/\\/g, "/");
    if (e.isDirectory()) return e.name === "node_modules" ? [] : roteiros(p);
    return e.name.endsWith(".sh") ? [p] : [];
  });
}

type Funcao = { nome: string; ini: number; fim: number };

/** Funções nome() { ... }: de uma linha só, ou até a primeira "}" sozinha. */
function funcoes(linhas: string[]): Funcao[] {
  const lista: Funcao[] = [];
  linhas.forEach((l, i) => {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{/);
    if (!m) return;
    if (/\}\s*;?\s*$/.test(l.slice(m[0].length))) {
      lista.push({ nome: m[1], ini: i, fim: i });
      return;
    }
    const fim = linhas.findIndex((x, k) => k > i && /^\}\s*$/.test(x));
    lista.push({ nome: m[1], ini: i, fim: fim === -1 ? linhas.length - 1 : fim });
  });
  return lista;
}

/**
 * Linha mais cedo a partir da qual a linha i pode rodar: fora de função, ela
 * mesma; dentro da função F, a menção mais cedo a F fora dela (num trap ou numa
 * chamada), subindo pelas funções que a mencionam.
 */
function ativacao(linhas: string[], fs: Funcao[], i: number, vistas = new Set<string>()): number {
  const dona = fs.find((f) => f.ini <= i && i <= f.fim && !(f.ini === f.fim && f.ini !== i));
  if (!dona || /^\s*trap\s/.test(linhas[i])) return i;
  if (vistas.has(dona.nome)) return Infinity;
  vistas.add(dona.nome);
  const nome = new RegExp(`(^|[^A-Za-z0-9_-])${dona.nome}([^A-Za-z0-9_-]|$)`);
  let cedo = Infinity;
  linhas.forEach((l, k) => {
    if ((k >= dona.ini && k <= dona.fim) || /^\s*#/.test(l) || !nome.test(l)) return;
    cedo = Math.min(cedo, ativacao(linhas, fs, k, new Set(vistas)));
  });
  return cedo;
}

/** Alvos (variáveis) de cada rm recursivo da linha. */
function alvosDeRmRecursivo(linha: string): string[] {
  const alvos: string[] = [];
  for (const m of linha.matchAll(/\brm\b([^;|&\n]*)/g)) {
    const partes = m[1].trim().split(/\s+/).filter(Boolean);
    let recursivo = false;
    let k = 0;
    for (; k < partes.length && partes[k].startsWith("-"); k++) {
      if (partes[k] === "--") {
        k++;
        break;
      }
      if (partes[k] === "--recursive" || /^-[A-Za-z]*[rR][A-Za-z]*$/.test(partes[k]))
        recursivo = true;
    }
    if (!recursivo) continue;
    for (const p of partes.slice(k)) {
      for (const v of p.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) alvos.push(v[1]);
    }
  }
  return alvos;
}

/** Problemas do roteiro (lista vazia = seguro). */
export function problemasDoRoteiro(texto: string): string[] {
  const linhas = texto.replace(/\r\n/g, "\n").split("\n");
  const fs = funcoes(linhas);
  const problemas: string[] = [];
  linhas.forEach((linha, i) => {
    if (/^\s*#/.test(linha)) return;
    for (const nome of alvosDeRmRecursivo(linha)) {
      const onde = `linha ${i + 1}: ${linha.trim()}`;
      if (DO_AMBIENTE.has(nome)) {
        problemas.push(`${nome} vem do ambiente (${onde})`);
        continue;
      }
      const atribuicao = new RegExp(`^\\s*${nome}=(.*)$`);
      const valores = linhas.map((l) => l.match(atribuicao)?.[1]).filter((v) => v !== undefined);
      const perigosos = valores.filter((v) => !VALOR_SEGURO.test(v.trim()));
      if (perigosos.length)
        problemas.push(
          `${nome} recebe valor que não é vazio nem mktemp: ${perigosos[0]} (${onde})`,
        );
      const limite = ativacao(linhas, fs, i);
      const cedo = Number.isFinite(limite) ? limite : i;
      if (!linhas.slice(0, cedo).some((l) => atribuicao.test(l)))
        problemas.push(`${nome} sem valor próprio antes do trap ou chamada que apaga (${onde})`);
    }
  });
  return problemas;
}

describe("roteiros .sh: rm recursivo só de pasta do próprio roteiro", () => {
  it("nenhum roteiro apaga variável sem valor próprio antes do trap", () => {
    const achados = RAIZES.flatMap((r) => roteiros(r)).flatMap((f) =>
      problemasDoRoteiro(readFileSync(f, "utf8")).map((p) => `${f}: ${p}`),
    );
    expect(achados).toEqual([]);
    // varre dezenas de roteiros do disco: com a máquina ocupada passa de 5 s
  }, 30_000);

  it("pega o defeito original e aceita a forma corrigida", () => {
    const defeito = [
      "set -eu",
      'limpar() { rm -rf "${TMP:-}"; }',
      "trap limpar EXIT",
      "TMP=$(mktemp -d)",
    ].join("\n");
    expect(problemasDoRoteiro(defeito)).toHaveLength(1);
    const corrigido = [
      "set -eu",
      'PROVA_TMP=""',
      'limpar() { [ -n "$PROVA_TMP" ] && case "$PROVA_TMP" in /tmp/*) rm -rf -- "$PROVA_TMP" ;; esac; }',
      "trap limpar EXIT",
      'PROVA_TMP=$(mktemp -d "/tmp/x.XXXXXX")',
    ].join("\n");
    expect(problemasDoRoteiro(corrigido)).toEqual([]);
    // mktemp antes do trap (a forma dos roteiros antigos) é segura
    expect(
      problemasDoRoteiro('TMP=$(mktemp -d)\nlimpar() {\n  rm -rf "$TMP"\n}\ntrap limpar EXIT'),
    ).toEqual([]);
  });

  it("pega as variações: trap indireto, -R, --recursive, valor perigoso e ambiente", () => {
    const indireto = [
      "set -eu",
      'limpar_real() { rm -rf "$TMP"; }',
      "limpar() {",
      "  limpar_real",
      "}",
      "trap limpar EXIT",
      "TMP=$(mktemp -d)",
    ].join("\n");
    expect(problemasDoRoteiro(indireto)).toHaveLength(1);
    expect(
      problemasDoRoteiro('trap limpar EXIT\nlimpar() { rm -Rf "$X"; }\nX=$(mktemp -d)'),
    ).toHaveLength(1);
    expect(
      problemasDoRoteiro('trap limpar EXIT\nlimpar() { rm --recursive -- "$X"; }\nX=$(mktemp -d)'),
    ).toHaveLength(1);
    expect(
      problemasDoRoteiro('X=""\nlimpar() { rm -rf "$X"; }\ntrap limpar EXIT\nX="$TMP"'),
    ).toHaveLength(1);
    expect(problemasDoRoteiro('trap x EXIT\nrm -rf "$TMPDIR/a"')).toHaveLength(1);
    expect(problemasDoRoteiro('TEMP=/tmp/a\ntrap x EXIT\nrm -rf "$TEMP"')).toHaveLength(1);
    // rm sem recursão (arquivo) não entra na regra
    expect(problemasDoRoteiro('trap x EXIT\nrm -f "$ARQ"')).toEqual([]);
  });
});
