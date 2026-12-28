import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** 1.301: segredo não entra no repositório. */
const SCRIPT = resolve("scripts/ci/varrer-segredos.mjs");
const corpo = "a1B2c3D4".repeat(8);
const jwt = (role: string) =>
  [{ alg: "HS256" }, { role }]
    .map((parte) => Buffer.from(JSON.stringify(parte)).toString("base64url"))
    .join(".") + ".assinatura";

// os valores são montados aqui: escritos por inteiro, a própria varredura reprovaria este arquivo
const ATAQUES: [string, string][] = [
  ["sk_live_", "sk_" + "live_" + corpo],
  ["rk_live_", "rk_" + "live_" + corpo],
  ["whsec_", "whsec" + "_" + corpo],
  ["GitHub", "ghp" + "_" + corpo],
  ["GitHub", "gho" + "_" + corpo],
  ["GitHub", "github" + "_pat_" + corpo],
  ["AKIA", "AK" + "IA" + "ABCD1234EFGH5678"],
  ["ASIA", "AS" + "IA" + "ABCD1234EFGH5678"],
  ["aws_secret_access_key", "AWS_SECRET_" + "ACCESS_KEY=" + "a1B2/c3D4+".repeat(4)],
  ["Resend", "re" + "_a1B2c3D4_" + corpo],
  ["Resend", "re" + "_" + corpo],
  ["Meta", "EA" + "A" + corpo],
  ["chave privada", "-----BEGIN " + "PRIVATE KEY-----"],
  ["chave privada", "-----BEGIN RSA " + "PRIVATE KEY-----"],
  ["sb_secret_", "sb_" + "secret_" + corpo],
  ["AIza", "AI" + "za" + corpo.slice(0, 35)],
  ["GOCSPX-", "GOC" + "SPX-" + corpo.slice(0, 28)],
  ["sk-", "sk" + "-proj-" + corpo],
  ["sk-", "sk" + "-" + corpo],
  ["gsk_", "gsk" + "_" + corpo],
  ["JWT service_role", jwt("service_role")],
];

const pastas: string[] = [];
function repositorio(arquivos: Record<string, string | Buffer>) {
  const raiz = mkdtempSync(join(tmpdir(), "segredos-"));
  pastas.push(raiz);
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    writeFileSync(join(raiz, nome), conteudo);
  }
  execFileSync("git", ["init", "-q"], { cwd: raiz });
  execFileSync("git", ["add", "-A"], { cwd: raiz });
  return raiz;
}
const varrer = (cwd: string) => spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8" });
afterAll(() => pastas.forEach((pasta) => rmSync(pasta, { recursive: true, force: true })));

describe("varredura de segredos", () => {
  it.each(ATAQUES)("ataque com %s: reprova com arquivo e linha, sem o valor", (nome, valor) => {
    const r = varrer(repositorio({ "config.ts": `// nada\nconst x = "${valor}";\n` }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/config\.ts:2 /);
    expect(r.stderr).toContain(nome);
    expect(r.stdout + r.stderr).not.toContain(valor);
  });

  it("segredo no nome do arquivo não vai para o log", () => {
    const valor = "sk_" + "live_" + corpo;
    const r = varrer(repositorio({ [valor]: valor }));
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(valor);
  });

  // criar link no Windows pede permissão que a máquina de quem desenvolve pode não ter
  it.skipIf(process.platform === "win32")("o destino de um link simbólico também conta", () => {
    const raiz = repositorio({});
    symlinkSync("sk_" + "live_" + corpo, join(raiz, "atalho"));
    execFileSync("git", ["add", "-A"], { cwd: raiz });
    expect(varrer(raiz).status).toBe(1);
  });

  it.each([["envio.jks"], ["envio.keystore"], ["AuthKey.p8"], ["loja.P12"], ["loja.pfx"]])(
    "arquivo de chave versionado reprova pelo nome: %s",
    (nome) => {
      const r = varrer(repositorio({ [nome]: Buffer.from([0x30, 0x82, 0x00, 0xff]) }));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`${nome}:1 arquivo de chave ou keystore`);
    },
  );

  it("lê também o que foi gravado em UTF-16", () => {
    const valor = "sk_" + "live_" + corpo;
    const r = varrer(repositorio({ "notas.txt": Buffer.from(`\ufeff${valor}`, "utf16le") }));
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(valor);
  });

  it("deixa passar o que é público ou curto demais para ser chave", () => {
    const limpo = [jwt("anon"), "sk_" + "live_x", "whsec" + "_teste", "re_simulado_ab12"];
    expect(varrer(repositorio({ "ok.ts": limpo.join("\n") })).status).toBe(0);
  });

  it("a exceção vale só para o arquivo dela", () => {
    const valor = "sb_" + "secret_" + corpo;
    const r = varrer(repositorio({ "public-health-separation.test.ts": valor }));
    expect(r.status).toBe(1);
  });

  it("a árvore atual passa", () => {
    const r = varrer(process.cwd());
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  }, 60_000);

  it("o CI roda a varredura antes do typecheck", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const passo = ci.indexOf("run: node scripts/ci/varrer-segredos.mjs");
    expect(passo).toBeGreaterThan(-1);
    expect(passo).toBeLessThan(ci.indexOf("run: npm run typecheck"));
  });
});

describe(".gitignore", () => {
  const ignorados = (argumentos: string[]) =>
    spawnSync("git", argumentos, { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

  it("chaves e contas de serviço ficam de fora, em qualquer pasta", () => {
    const nomes = [
      "android/app/envio.jks",
      "envio.keystore",
      "certs/servidor.pem",
      "AuthKey.p8",
      "assinatura.p12",
      "assinatura.pfx",
      "android/app/google-services.json",
      "ios/App/App/GoogleService-Info.plist",
      "brizu-service-account.json",
      "service_account.json",
      "serviceAccountKey.json",
      "brizu-firebase-adminsdk-abc.json",
    ];
    expect(ignorados(["check-ignore", "--no-index", ...nomes])).toEqual(nomes);
  });

  it("nada que já é versionado passa a ser ignorado", () => {
    expect(ignorados(["ls-files", "--cached", "--ignored", "--exclude-standard"])).toEqual([]);
  });
});
