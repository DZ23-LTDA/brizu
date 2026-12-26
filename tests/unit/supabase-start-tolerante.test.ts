import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * O `supabase start` do CI só repete quando a falha é de AMBIENTE (limite do
 * registro de imagens, rede, porta presa por uma tentativa anterior), limpando o
 * projeto entre as tentativas pelo nome exato; qualquer outro erro falha na
 * primeira. Aqui o supabase, o docker e o sleep são dublês que anotam as chamadas.
 */
// Cada caso roda o roteiro de verdade num bash, com o supabase, o docker e o sleep de mentira, e o
// roteiro chama o docker e o start várias vezes por tentativa: de 0,3 a 3,6 s por caso sozinho no
// brizu-unit (medido em 23/12), mais com a máquina ocupada. Prazo próprio de 30 s por caso, só neste
// arquivo (o custo é o do bash e dos subprocessos, não dá para encurtá-lo sem deixar de rodar o roteiro).
vi.setConfig({ testTimeout: 30_000 });

const barras = (caminho: string) => caminho.split("\\").join("/");
const raiz = resolve(__dirname, "../..");
const ROTEIRO = barras(join(raiz, "scripts/ci/supabase-start-tolerante.sh"));
const PROJ = "projeto_teste";
const pastas: string[] = [];

const LIMITE =
  "Error response from daemon: toomanyrequests: Rate exceeded\nfailed to pull public.ecr.aws/supabase/postgres";
const PORTA =
  "failed to start containers: Error response from daemon: failed to bind host port 0.0.0.0:54322: address already in use";
const ERRO_REAL = "failed to parse config: invalid value for [auth] site_url";

type Resposta = { saida: string; codigo: number };

function rodar(respostas: Resposta[], opcoes: { esperas?: string } = {}) {
  const pasta = barras(mkdtempSync(join(tmpdir(), "sb-start-")));
  pastas.push(pasta);
  const workdir = `${pasta}/projeto`;
  mkdirSync(`${workdir}/supabase`, { recursive: true });
  writeFileSync(`${workdir}/supabase/config.toml`, `project_id = "${PROJ}"\n`);
  const chamadas = `${pasta}/chamadas.log`;
  writeFileSync(chamadas, "");
  respostas.forEach((r, i) => {
    writeFileSync(`${pasta}/resposta-${i + 1}.txt`, r.saida);
    writeFileSync(`${pasta}/codigo-${i + 1}.txt`, String(r.codigo));
  });
  writeFileSync(`${pasta}/contador`, "0");
  writeFileSync(
    `${pasta}/supabase`,
    [
      "#!/usr/bin/env bash",
      `echo "supabase $*" >> "${chamadas}"`,
      'if [ "$1" = start ]; then',
      `  n=$(( $(cat "${pasta}/contador") + 1 )); echo "$n" > "${pasta}/contador"`,
      `  cat "${pasta}/resposta-$n.txt"; exit "$(cat "${pasta}/codigo-$n.txt")"`,
      "fi",
      "",
    ].join("\n"),
  );
  // o docker conhece um contêiner deste projeto, um de OUTRO projeto e um de outro
  // serviço qualquer: a limpeza só pode tocar no deste projeto
  writeFileSync(
    `${pasta}/docker`,
    [
      "#!/usr/bin/env bash",
      `echo "docker $*" >> "${chamadas}"`,
      'if [ "$1 $2" = "ps -a" ]; then',
      `  printf '%s\\n' supabase_db_${PROJ} supabase_kong_${PROJ} supabase_db_outro_projeto supabase_db_${PROJ}_copia postgres-do-pc`,
      "fi",
      "",
    ].join("\n"),
  );
  writeFileSync(`${pasta}/dormir`, `#!/usr/bin/env bash\necho "dormir $*" >> "${chamadas}"\n`);
  for (const f of ["supabase", "docker", "dormir"]) chmodSync(`${pasta}/${f}`, 0o755);
  const resumo = `${pasta}/resumo.md`;
  const r = spawnSync("bash", [ROTEIRO, workdir, "-x", "studio,realtime"], {
    env: {
      ...process.env,
      SUPABASE_CLI: `${pasta}/supabase`,
      DOCKER: `${pasta}/docker`,
      DORMIR: `${pasta}/dormir`,
      ESPERAS_S: opcoes.esperas ?? "30 60 120",
      // portas que ninguém escuta: a espera pela porta livre não dorme
      PORTAS_SUPABASE: "1",
      ESPERA_PORTA_S: "1",
      GITHUB_STEP_SUMMARY: resumo,
    },
    encoding: "utf8",
  });
  const log = readFileSync(chamadas, "utf8").trim().split("\n").filter(Boolean);
  return {
    codigo: r.status,
    saida: `${r.stdout}${r.stderr}`,
    log,
    starts: log.filter((l) => l.startsWith("supabase start")),
    resumo: existsSync(resumo) ? readFileSync(resumo, "utf8") : "",
  };
}

afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

describe("supabase start com novas tentativas só para falha de ambiente", () => {
  it("sobe de primeira: uma chamada, sem limpeza nem espera", () => {
    const r = rodar([{ saida: "Started supabase local development setup.", codigo: 0 }]);
    expect(r.codigo).toBe(0);
    expect(r.starts).toHaveLength(1);
    expect(r.starts[0]).toMatch(/^supabase start --workdir \S+\/projeto -x studio,realtime$/);
    expect(r.log.some((l) => l.startsWith("supabase stop") || l.startsWith("dormir"))).toBe(false);
    expect(r.resumo).toContain("tentativa 1: subiu");
  });

  it.each([1, 2, 3])(
    "limite do registro %i vez(es) e depois sobe: verde, com limpeza e espera crescente",
    (falhas) => {
      const respostas = [
        ...Array.from({ length: falhas }, () => ({ saida: LIMITE, codigo: 1 })),
        { saida: "Started", codigo: 0 },
      ];
      const r = rodar(respostas);
      expect(r.codigo).toBe(0);
      expect(r.starts).toHaveLength(falhas + 1);
      expect(r.log.filter((l) => l.startsWith("supabase stop --no-backup"))).toHaveLength(falhas);
      expect(r.log.filter((l) => l.startsWith("dormir ")).map((l) => l.split(" ")[1])).toEqual(
        ["30", "60", "120"].slice(0, falhas),
      );
      expect(r.saida).toContain(`Supabase subiu na tentativa ${falhas + 1} de 4`);
      // o resumo do job conta cada tentativa de ambiente
      expect(r.resumo.match(/falhou por AMBIENTE/g)).toHaveLength(falhas);
      expect(r.resumo).toContain(`tentativa ${falhas + 1}: subiu`);
    },
  );

  it("limite nas 4 tentativas: falha de AMBIENTE (saída 75), nunca verde", () => {
    const r = rodar(Array.from({ length: 4 }, () => ({ saida: LIMITE, codigo: 1 })));
    expect(r.codigo).toBe(75);
    expect(r.starts).toHaveLength(4);
    expect(r.saida).toContain("::error title=Falha de AMBIENTE::");
    expect(r.resumo).toContain("**Falha de AMBIENTE:**");
    expect(r.resumo.match(/falhou por AMBIENTE/g)).toHaveLength(4);
    // depois da última não limpa nem espera à toa
    expect(r.log.filter((l) => l.startsWith("dormir "))).toHaveLength(3);
  });

  it("erro que não é de ambiente falha na primeira, com o código do start, sem repetir", () => {
    const r = rodar([
      { saida: ERRO_REAL, codigo: 3 },
      { saida: "Started", codigo: 0 },
    ]);
    expect(r.codigo).toBe(3);
    expect(r.starts).toHaveLength(1);
    expect(r.log.some((l) => l.startsWith("supabase stop") || l.startsWith("dormir"))).toBe(false);
    expect(r.saida).toContain("não é de ambiente");
    expect(r.saida).not.toContain("Falha de AMBIENTE");
    expect(r.resumo).toContain("NÃO é ambiente: não repetido");
  });

  it("porta presa pela tentativa anterior é ambiente: limpa e tenta de novo", () => {
    const r = rodar([
      { saida: LIMITE, codigo: 1 },
      { saida: PORTA, codigo: 1 },
      { saida: "Started", codigo: 0 },
    ]);
    expect(r.codigo).toBe(0);
    expect(r.starts).toHaveLength(3);
  });

  it.each([
    [
      'Error response from daemon: Get "https://public.ecr.aws/v2/": net/http: TLS handshake timeout',
    ],
    [
      "failed to pull image public.ecr.aws/supabase/gotrue: read tcp 10.1.0.4:41234->1.2.3.4:443: connection reset by peer",
    ],
    ["Error starting userland proxy: listen tcp4 0.0.0.0:54321: bind: address already in use"],
    ["Bind for 0.0.0.0:54322 failed: port is already allocated"],
    ["failed to bind host port for 0.0.0.0:54322:172.18.0.2:5432: address already in use"],
    [
      'Error response from daemon: Get "https://public.ecr.aws/v2/": dial tcp: lookup public.ecr.aws: Temporary failure in name resolution',
    ],
    ["failed to pull image public.ecr.aws/supabase/storage-api: unexpected EOF"],
    ['Error response from daemon: Get "https://public.ecr.aws/v2/": EOF'],
    [
      "failed to pull image public.ecr.aws/supabase/kong: dial tcp 1.2.3.4:443: connect: connection timed out",
    ],
    ["Bind for :::54321 failed: port is already allocated"],
    [
      'failed to pull image "public.ecr.aws/supabase/gotrue": failed to resolve reference "public.ecr.aws/supabase/gotrue": unexpected status code 503 Service Unavailable',
    ],
    ["failed to pull docker image: Error response from daemon: 429 Too Many Requests"],
    [
      'Error response from daemon: failed to do request: Head "https://public.ecr.aws/v2/supabase/gotrue/manifests/v2": unexpected status from HEAD request to https://public.ecr.aws/v2/supabase/gotrue/manifests/v2: 503 Service Unavailable',
    ],
    ['Error response from daemon: Head "https://mirror.exemplo.com/v2/x/manifests/1": i/o timeout'],
    [
      "unexpected status from GET request to https://production.cloudflare.docker.com/registry-v2/x: 503 Service Unavailable",
    ],
    // CDN das camadas do GHCR, pedido https:// ao registro
    [
      'Error response from daemon: Get "https://pkg-containers.githubusercontent.com/ghcr1/blobs/x": net/http: TLS handshake timeout',
    ],
    // pedido de manifesto de um registro fora da lista: o /v2/ no meio da URL basta
    [
      'Error response from daemon: Get "https://registro.exemplo.com/v2/x/manifests/1": i/o timeout',
    ],
    [
      'Error response from daemon: failed to register layer: Get "https://d2glxqk2uabbnd.cloudfront.net/x": net/http: TLS handshake timeout',
    ],
    ['Error response from daemon: Get "https://mirror.exemplo.com/v2/": i/o timeout'],
    [
      "failed to pull image public.ecr.aws/supabase/realtime: received unexpected HTTP status: 503 Service Unavailable",
    ],
    [
      "Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:54321 -> 0.0.0.0:0: listen tcp 0.0.0.0:54321: bind: address already in use",
    ],
  ])("registro, rede do pull e porta do host, no contexto, são ambiente: %s", (saida) => {
    const r = rodar([
      { saida, codigo: 1 },
      { saida: "Started", codigo: 0 },
    ]);
    expect(r.codigo).toBe(0);
    expect(r.starts).toHaveLength(2);
  });

  // o mesmo texto passageiro FORA do contexto do registro ou do bind é erro do
  // projeto: falha na primeira, nunca vira "Falha de AMBIENTE" (saída 75)
  it.each([
    [
      "service auth is unhealthy: Error status 429 Too Many Requests: rate limited by GOTRUE_RATE_LIMIT",
    ],
    ["failed to connect to postgres: dial tcp 127.0.0.1:54322: i/o timeout"],
    ["storage: migration failed: read: connection reset by peer"],
    ["auth: could not listen: address already in use"],
    // "listen tcp" de um serviço do projeto, sem o prefixo do bind do Docker
    ["listen tcp :9999: bind: address already in use"],
    ["listen tcp 127.0.0.1:9999: bind: address already in use"],
    // DNS, EOF e 5xx do daemon fora de um pull: genéricos demais, não repetem
    ["Error response from daemon: received unexpected HTTP status: 503 Service Unavailable"],
    ["Error response from daemon: error while creating mount source path: unexpected EOF"],
    ["Error response from daemon: lookup minha-rede-interna: no such host"],
    // rede do daemon fora de um pull: pode ser do projeto, não repete
    ["Error response from daemon: failed to create network supabase_network_x: i/o timeout"],
    ["Error response from daemon: failed to start container: connection reset by peer"],
    // 429 ou "Rate exceeded" do daemon fora de um pull: não é o limite do registro
    ["Error response from daemon: failed to create container: 429 Too Many Requests"],
    ["Error response from daemon: start failed: Rate exceeded"],
    // o nome da imagem num erro do daemon fora do pull não é pedido ao registro
    [
      "Error response from daemon: failed to start container for public.ecr.aws/supabase/kong: connection refused",
    ],
    // porta sem host: não é o bind do Docker com o host
    ["Bind for :54321 failed: port is already allocated"],
    // contexto do daemon e texto passageiro em linhas DIFERENTES não casam: o
    // segundo grep só lê as linhas que o primeiro filtrou
    [
      "Error response from daemon: No such container: supabase_vector_x\nservice auth is unhealthy: Error status 429 Too Many Requests",
    ],
  ])("texto passageiro solto, num serviço do projeto, não é ambiente: %s", (saida) => {
    const r = rodar([
      { saida, codigo: 1 },
      { saida: "Started", codigo: 0 },
    ]);
    expect(r.codigo).toBe(1);
    expect(r.starts).toHaveLength(1);
    expect(r.saida).toContain("não é de ambiente");
    expect(r.saida).not.toContain("Falha de AMBIENTE");
  });

  it("a limpeza remove só o que é deste project_id, pelo nome exato", () => {
    const r = rodar([
      { saida: LIMITE, codigo: 1 },
      { saida: "Started", codigo: 0 },
    ]);
    const removidos = r.log.filter((l) => l.startsWith("docker rm -f ")).map((l) => l.slice(13));
    expect(removidos.sort()).toEqual([`supabase_db_${PROJ}`, `supabase_kong_${PROJ}`]);
    expect(r.log).toContain(`docker network rm supabase_network_${PROJ}`);
    // nada de padrão solto nem de outro projeto
    for (const l of r.log.filter((x) => x.startsWith("docker "))) {
      expect(l).not.toMatch(/outro_projeto|_copia|postgres-do-pc|\*|prune|--filter/);
    }
    for (const l of r.log.filter((x) => x.startsWith("docker volume rm"))) {
      expect(l).toMatch(new RegExp(`^docker volume rm -f supabase_[a-z_]+_${PROJ}$`));
    }
  });

  it("project_id ausente no config.toml: falha sem chamar o start", () => {
    const pasta = barras(mkdtempSync(join(tmpdir(), "sb-start-")));
    pastas.push(pasta);
    mkdirSync(`${pasta}/supabase`);
    writeFileSync(`${pasta}/supabase/config.toml`, "# sem project_id\n");
    const r = spawnSync("bash", [ROTEIRO, pasta], {
      env: { ...process.env, SUPABASE_CLI: "false", DOCKER: "false", DORMIR: "false" },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("project_id inválido");
  });
});

describe("quem chama o start tolerante", () => {
  const acao = readFileSync(
    join(raiz, ".github/actions/banco-descartavel-pronto/action.yml"),
    "utf8",
  );
  const medir = readFileSync(join(raiz, ".github/workflows/medir-desempenho.yml"), "utf8");

  it("a ação do banco e a medição usam o roteiro, e nenhum start direto sobra", () => {
    for (const texto of [acao, medir]) {
      expect(texto).toContain('bash scripts/ci/supabase-start-tolerante.sh "$SB"');
      expect(texto).not.toMatch(/supabase@[\d.]+ start/);
    }
  });

  it("as migrações seguem num passo próprio, fora das novas tentativas, parando no primeiro erro", () => {
    const start = acao.indexOf("supabase-start-tolerante.sh");
    const migracoes = acao.indexOf("- name: Apply all migrations with psql");
    expect(migracoes).toBeGreaterThan(start);
    const passo = acao.slice(migracoes, acao.indexOf("\n    - name:", migracoes + 1));
    expect(passo).toContain(
      "psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -f /tmp/migracao.sql",
    );
    expect(passo).toContain("set -euo pipefail");
    expect(passo).not.toContain("supabase-start-tolerante");
  });
});
