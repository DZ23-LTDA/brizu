/**
 * A conversa entre o Brizu e o motor fiscal, gravada uma vez e repetida nos testes.
 *
 * Sem variável de ambiente, o teste ouve a fita: cada pedido do Brizu tem de ser IGUAL ao gravado, na mesma ordem. Com
 * CONTRATO_MOTOR_URL (scripts/fiscal/subir-motor-de-teste.py), o mesmo teste conversa com o motor ligado e grava a fita nova.
 * A chave do motor nunca entra na fita.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Pedido = { metodo: string; caminho: string; corpo?: unknown };
type Fala = { pedido: Pedido; resposta: { status: number; corpo?: unknown; base64?: string } };
type Fita = { motor: string; gravadaEm: string; cenas: Record<string, Fala[]> };

const ARQUIVO = "tests/fixtures/motor-fiscal/conversa.json";
const AO_VIVO = process.env.CONTRATO_MOTOR_URL;
// gravar cria conta, emite e cancela: só no motor desta máquina (o outro nome é ela vista de dentro do contêiner)
if (
  AO_VIVO &&
  !["127.0.0.1", "localhost", "[::1]", "host.docker.internal"].includes(new URL(AO_VIVO).hostname)
)
  throw new Error("CONTRATO_MOTOR_URL tem de ser o motor desta máquina");

const fita: Fita = AO_VIVO
  ? {
      motor: "",
      gravadaEm: new Date().toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" }),
      cenas: {},
    }
  : (JSON.parse(readFileSync(ARQUIVO, "utf8")) as Fita);

/** o dia da conversa: a competência do pedido depende dele */
export const DIA_DA_FITA = fita.gravadaEm;
export const ORIGEM = AO_VIVO ?? "https://motor.teste.invalid";
/** o commit do motor; ao gravar, quem diz é o próprio motor ligado */
export async function versaoDoMotor(): Promise<string> {
  const ligado = await preparar<{ commit: string }>("/_teste/versao", {
    metodo: "POST",
    corpo: {},
  });
  if (ligado) fita.motor = ligado.commit;
  return fita.motor;
}
export const GRAVANDO = !!AO_VIVO;
/** Vai no nome do teste: só ao vivo ele prova o motor de hoje e a contagem de notas; na fita, prova o Brizu. */
export const COMO_FOI = AO_VIVO
  ? "ao vivo, gravando"
  : `só a fita: motor ${fita.motor.slice(0, 8)}, gravada em ${fita.gravadaEm}`;

/** O que o motor sorteia para a conta de teste também não entra, nem a assinatura e o certificado (fictício) do XML. */
const semSegredo = (nome: string, valor: unknown): unknown => {
  if (typeof valor !== "string") return valor;
  return nome === "segredo" || nome === "api_key_prefix"
    ? "valor-de-teste-trocado-na-gravacao"
    : valor.replace(
        /(<(?:\w+:)?(?:X509Certificate|SignatureValue|DigestValue)>)[^<]*/g,
        "$1TROCADO",
      );
};
/** Do PDF só o começo: o Brizu confere a marca, e o tamanho de verdade é conferido ao gravar. */
const COMECO_DO_PDF = 64;

/** Fora da cena (criar conta, cadastro fiscal): só ao vivo, e não vai para a fita. */
export async function preparar<T>(
  caminho: string,
  init: { metodo: string; chave?: string; corpo: unknown },
): Promise<T | null> {
  if (!AO_VIVO) return null;
  const r = await fetch(`${AO_VIVO}${caminho}`, {
    method: init.metodo,
    headers: {
      "Content-Type": "application/json",
      ...(init.chave ? { "X-API-Key": init.chave } : {}),
    },
    body: JSON.stringify(init.corpo),
  });
  if (!r.ok) throw new Error(`preparar ${caminho}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

/** Roda a cena com o fetch gravado ou gravando, e confere que o Brizu fez todos os pedidos dela. */
export async function cena<T>(nome: string, fazer: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const falas: Fala[] = AO_VIVO ? [] : (fita.cenas[nome] ?? []);
  if (!AO_VIVO && !falas.length) throw new Error(`a fita não tem a cena "${nome}"`);
  let daVez = 0;
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    const pedido: Pedido = {
      metodo: init?.method ?? "GET",
      caminho: u.pathname + u.search,
      ...(init?.body ? { corpo: JSON.parse(String(init.body)) as unknown } : {}),
    };
    if (AO_VIVO) {
      const r = await original(url, init);
      const bytes = Buffer.from(await r.arrayBuffer());
      const json = (r.headers.get("content-type") ?? "").includes("json");
      falas.push({
        pedido,
        resposta: {
          status: r.status,
          ...(json
            ? { corpo: JSON.parse(bytes.toString("utf8"), semSegredo) as unknown }
            : { base64: bytes.subarray(0, COMECO_DO_PDF).toString("base64") }),
        },
      });
      return new Response(bytes, { status: r.status, headers: r.headers });
    }
    const fala = falas[daVez++];
    const igual = JSON.stringify(fala?.pedido) === JSON.stringify(pedido);
    if (!fala || !igual) {
      const erro = `cena "${nome}": o Brizu pediu ${JSON.stringify(pedido)}; a fita tem ${JSON.stringify(fala?.pedido)}`;
      divergencias.push(erro);
      throw new Error(erro);
    }
    const { status, corpo, base64 } = fala.resposta;
    return new Response(
      base64 === undefined ? JSON.stringify(corpo) : Buffer.from(base64, "base64"),
      {
        status,
      },
    );
  };
  // o Brizu engole o erro do fetch (vira "sem resposta"): a divergência é cobrada aqui
  const divergencias: string[] = [];
  try {
    const resultado = await fazer();
    if (divergencias.length) throw new Error(divergencias[0]);
    if (!AO_VIVO && daVez !== falas.length)
      throw new Error(`cena "${nome}": o Brizu fez ${daVez} de ${falas.length} pedidos`);
    if (AO_VIVO) fita.cenas[nome] = falas;
    return resultado;
  } finally {
    globalThis.fetch = original;
  }
}

/** No fim do arquivo de teste. Ouvindo a fita, não faz nada. */
export function guardarFita(): void {
  if (AO_VIVO) writeFileSync(ARQUIVO, `${JSON.stringify(fita, null, 2)}\n`);
}
