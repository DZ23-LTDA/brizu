/**
 * scripts/db/ensaio-descartavel.sh com ENSAIO_PROVA_COM_AUTH: o roteiro roda de verdade, com um `docker` e um
 * `node` de mentira que só anotam o que receberam. Sem a variável nada muda; com ela o Auth sobe sem porta, sem
 * baixar imagem e sem segredo em argumento, e os dois contêineres saem no fim, na falha e na interrupção.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const PROVA = "scripts/db/alvo-do-banco.sh";
const PRAZO = 120_000;

let pasta: string;
let registro: string;

// anota uma linha por chamada; responde o mínimo que o roteiro lê
const DOCKER = `#!/bin/sh
{ printf '%s' "$1"; shift; for a in "$@"; do printf ' %s' "$a" | tr '\\n' ' '; done; echo; } >> "$REGISTRO"
case "$*" in
  *aplicadas=*) cat >/dev/null; echo "aplicadas=$(ls supabase/migrations/*.sql | wc -l | tr -d ' ')" ;;
  *Config.Image*) echo imagem-local ;;
  *'SHOW cron.launch_active_jobs'*) echo off ;;
  "-i "*) cat >/dev/null ;;
esac
case "$*" in *"$FALHA_EM"*) [ -n "$FALHA_EM" ] && exit 1 ;; esac
exit 0
`;

function ambiente(extra: Record<string, string>) {
  return {
    ...process.env,
    PATH: `${pasta}:${process.env.PATH}`,
    REGISTRO: registro,
    FALHA_EM: "",
    ENSAIO_SESSAO: "teste",
    ENSAIO_MANTER: "",
    ENSAIO_ATE: "",
    ENSAIO_PROVA_COM_AUTH: "",
    ...extra,
  };
}
const rodar = (extra: Record<string, string> = {}) => {
  const r = spawnSync("sh", ["scripts/db/ensaio-descartavel.sh"], {
    cwd: RAIZ,
    env: ambiente(extra),
    encoding: "utf8",
  });
  return { codigo: r.status, saida: r.stdout + r.stderr };
};
const chamadas = () => (existsSync(registro) ? readFileSync(registro, "utf8").split("\n") : []);
const nomeDoBanco = () =>
  /run -d --name (brizu-ensaio-teste-[0-9a-f]{12}) /.exec(chamadas().join("\n"))![1]!;
const apagados = () => chamadas().filter((l) => l.startsWith("rm -f -v "));

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), "ensaio-auth-"));
  registro = join(pasta, "registro.txt");
  for (const [nome, corpo] of [
    ["docker", DOCKER],
    ["node", `#!/bin/sh\necho "node $*" >> "$REGISTRO"\n`],
    ["sleep", "#!/bin/sh\nexit 0\n"],
  ] as const) {
    writeFileSync(join(pasta, nome), corpo);
    chmodSync(join(pasta, nome), 0o755);
  }
});
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

describe("sem ENSAIO_PROVA_COM_AUTH", () => {
  it(
    "nenhum Auth fica no ar, e o test-db-local roda como antes",
    () => {
      expect(rodar().codigo).toBe(0);
      expect(chamadas().filter((l) => l.startsWith("run -d "))).toHaveLength(1);
      expect(chamadas().join("\n")).not.toMatch(/-auth\b.*9999|--name \S+-auth/);
      expect(chamadas()).toContain("node scripts/test-db-local.mjs");
      expect(apagados()).toEqual([`rm -f -v ${nomeDoBanco()}`]);
    },
    PRAZO,
  );
});

describe("com ENSAIO_PROVA_COM_AUTH", () => {
  it(
    "o Auth entra na rede do banco, sem porta, sem baixar imagem, com a etiqueta e sem segredo no argumento",
    () => {
      const { codigo } = rodar({ ENSAIO_PROVA_COM_AUTH: PROVA });
      expect(codigo).toBe(0);
      const banco = nomeDoBanco();
      const [doBanco, doAuth, ...resto] = chamadas().filter((l) => l.startsWith("run -d "));
      expect(resto).toEqual([]);
      expect(doAuth).toContain(`--name ${banco}-auth --pull=never --network container:${banco} `);
      expect(doAuth).not.toMatch(/ (-p|-P|--publish\S*) /);
      const etiqueta = /brizu\.ensaio=[0-9a-f]{24}/;
      expect(etiqueta.exec(doAuth!)![0]).toBe(etiqueta.exec(doBanco!)![0]);
      expect(doAuth).toContain("-e GOTRUE_SMTP_HOST= ");
      expect(doAuth).toContain("-e GOTRUE_DISABLE_SIGNUP=true ");
      // o segredo e a senha são sorteados com 48 e 64 dígitos: nenhum passa por argumento
      expect(chamadas().join("\n")).not.toMatch(/[0-9a-f]{48}/);
      expect(chamadas()).not.toContain("node scripts/test-db-local.mjs");
      expect(apagados()).toEqual([`rm -f -v ${banco}-auth`, `rm -f -v ${banco}`]);
    },
    PRAZO,
  );

  it(
    "com ENSAIO_AUTH_COM_ENVIO, pede código de verdade e só fala com os servidores falsos de dentro do contêiner",
    () => {
      const envio = { ENSAIO_PROVA_COM_AUTH: PROVA, ENSAIO_AUTH_COM_ENVIO: "1" };
      expect(rodar(envio).codigo).toBe(0);
      const doAuth = chamadas().filter((l) => l.startsWith("run -d "))[1]!;
      expect(doAuth).toContain("-e GOTRUE_SMS_AUTOCONFIRM=false ");
      expect(doAuth).toContain("-e GOTRUE_SMTP_HOST=127.0.0.1 ");
      expect(doAuth).toContain("-e GOTRUE_DISABLE_SIGNUP=false ");
      expect(doAuth).toContain("-e GOTRUE_HOOK_SEND_SMS_URI=http://127.0.0.1:9998/hook ");
      expect(doAuth).not.toMatch(/ (-p|-P|--publish\S*) /);
      // o segredo do hook vai só pelo ambiente
      expect(doAuth).toContain("-e GOTRUE_HOOK_SEND_SMS_SECRETS ");
      expect(chamadas().join("\n")).not.toContain("whsec_");
      expect(doAuth).not.toContain("GOTRUE_HOOK_SEND_EMAIL");
      expect(rodar({ ...envio, ENSAIO_AUTH_LIMITE_SMS: "5 -p 80:80" }).codigo).toBe(2);
    },
    PRAZO,
  );

  it(
    "com ENSAIO_AUTH_COM_GANCHO, o e-mail também vai para o servidor falso, com o segredo só pelo ambiente",
    () => {
      const gancho = { ENSAIO_AUTH_COM_ENVIO: "1", ENSAIO_AUTH_COM_GANCHO: "1" };
      expect(rodar({ ENSAIO_PROVA_COM_AUTH: PROVA, ...gancho }).codigo).toBe(0);
      const doAuth = chamadas().filter((l) => l.startsWith("run -d "))[1]!;
      expect(doAuth).toContain("-e GOTRUE_HOOK_SEND_EMAIL_URI=http://127.0.0.1:9996/hook ");
      expect(doAuth).toContain("-e GOTRUE_HOOK_SEND_EMAIL_SECRETS ");
      expect(chamadas().join("\n")).not.toContain("whsec_");
    },
    PRAZO,
  );

  it.each([
    ["o Auth não sobe", "-auth --pull=never"],
    ["o Auth não responde", "9999/health"],
  ])(
    "%s: sai com erro e apaga os dois",
    (_caso, falha) => {
      const { codigo } = rodar({ ENSAIO_PROVA_COM_AUTH: PROVA, FALHA_EM: falha });
      expect(codigo).toBe(2);
      const banco = nomeDoBanco();
      expect(apagados()).toEqual([`rm -f -v ${banco}-auth`, `rm -f -v ${banco}`]);
    },
    PRAZO,
  );

  it(
    "a prova reprova: o código dela chega a quem chamou, e os dois saem",
    () => {
      writeFileSync(
        join(pasta, "sh"),
        `#!/bin/sh\ncase "$1" in ${PROVA}) exit 7 ;; esac\nexec /bin/sh "$@"\n`,
      );
      chmodSync(join(pasta, "sh"), 0o755);
      expect(rodar({ ENSAIO_PROVA_COM_AUTH: PROVA }).codigo).toBe(7);
      const banco = nomeDoBanco();
      expect(apagados()).toEqual([`rm -f -v ${banco}-auth`, `rm -f -v ${banco}`]);
    },
    PRAZO,
  );

  it.each(["SIGTERM", "SIGHUP"] as const)(
    "interrompido no meio (%s): apaga os dois",
    async (sinal) => {
      // a espera pelo Auth fica presa até o sinal chegar
      writeFileSync(
        join(pasta, "docker"),
        DOCKER.replace(
          "exit 0\n",
          'case "$*" in *9999/health*) echo presa > "$REGISTRO.presa"; /bin/sleep 3 ;; esac\nexit 0\n',
        ),
      );
      const p = spawn("sh", ["scripts/db/ensaio-descartavel.sh"], {
        cwd: RAIZ,
        env: ambiente({ ENSAIO_PROVA_COM_AUTH: PROVA }),
        stdio: "ignore",
      });
      const fim = new Promise<number | null>((ok) => p.on("exit", (c) => ok(c)));
      await expect.poll(() => existsSync(`${registro}.presa`), { timeout: 60_000 }).toBe(true);
      p.kill(sinal);
      expect(await fim).toBe(130);
      const banco = nomeDoBanco();
      expect(apagados()).toEqual([`rm -f -v ${banco}-auth`, `rm -f -v ${banco}`]);
    },
    PRAZO,
  );

  it.each([
    ["fora do repositório", { ENSAIO_PROVA_COM_AUTH: "../fora.sh" }],
    ["caminho absoluto", { ENSAIO_PROVA_COM_AUTH: "/tmp/x.sh" }],
    ["arquivo que não existe", { ENSAIO_PROVA_COM_AUTH: "scripts/nao-existe.sh" }],
    ["outro tipo de arquivo", { ENSAIO_PROVA_COM_AUTH: "package.json" }],
    [
      "banco pela metade",
      { ENSAIO_PROVA_COM_AUTH: PROVA, ENSAIO_ATE: "20261124003389", ENSAIO_MANTER: "1" },
    ],
  ])("%s: recusa antes de criar contêiner", (_caso, extra) => {
    expect(rodar(extra).codigo).toBe(2);
    expect(chamadas()).toEqual([]);
  });
});
