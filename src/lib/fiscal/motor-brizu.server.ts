/**
 * O Emissor do Brizu (motor de notas): o único ponto do app que fala com ele.
 *
 * - O endereço vem só do ambiente (MOTOR_FISCAL_URL), nunca do estabelecimento: endereço digitado por quem usa faria o
 *   servidor chamar qualquer lugar, inclusive a rede interna.
 * - Não segue redirecionamento (a chave iria junto), tem prazo e limite de tamanho.
 * - Nada do que sai daqui leva a chave nem o texto do erro da rede: um cabeçalho inválido, por exemplo, faz o fetch
 *   lançar um erro com a própria chave dentro.
 */
import { ambienteFiscal, lerAmbiente } from "@/lib/config/ambiente.server";
import { normalizarCnpj } from "@/lib/comum/cnpj";
import { codigoDeServico, type MotivoDaChave } from "@/lib/fiscal/emissor";
import { lerBytesAte } from "@/lib/infra/corpo-limitado";

const PRAZO_MS = 10_000;
/** O motor fala com o órgão antes de responder. */
const PRAZO_DE_ENVIO_MS = 30_000;
const TAMANHO_MAX = 256 * 1024;

/** A origem do motor, ou null quando a plataforma ainda não o ligou (ou o endereço não serve). */
export function enderecoDoMotor(): string | null {
  const valor = lerAmbiente("MOTOR_FISCAL_URL");
  if (!valor) return null;
  try {
    const u = new URL(valor);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    return u.protocol === "https:" || (local && u.protocol === "http:") ? u.origin : null;
  } catch {
    return null;
  }
}

export type RespostaDoMotor = {
  status: number;
  corpo: Buffer;
  /** o que o motor pediu para esperar (Retry-After); 0 = não pediu */
  esperaSegundos: number;
};

/** GET, ou POST quando há corpo. null: sem resposta que sirva (rede, prazo, redirecionamento, corpo grande demais). */
export async function pedirAoMotor(
  origem: string,
  chave: string,
  caminho: string,
  opcoes: { corpo?: unknown; max?: number } = {},
): Promise<RespostaDoMotor | null> {
  const envia = opcoes.corpo !== undefined;
  try {
    const r = await fetch(`${origem}${caminho}`, {
      method: envia ? "POST" : "GET",
      headers: {
        "X-API-Key": chave,
        Accept: "*/*",
        ...(envia ? { "Content-Type": "application/json" } : {}),
      },
      body: envia ? JSON.stringify(opcoes.corpo) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(envia ? PRAZO_DE_ENVIO_MS : PRAZO_MS),
    });
    const bytes = await lerBytesAte(r, opcoes.max ?? TAMANHO_MAX);
    const espera = Number(r.headers.get("retry-after"));
    return (
      bytes && {
        status: r.status,
        corpo: Buffer.from(bytes),
        esperaSegundos: Number.isFinite(espera) && espera > 0 ? Math.ceil(espera) : 0,
      }
    );
  } catch {
    return null;
  }
}

/** O corpo em JSON, ou null. */
export function jsonDoMotor(r: RespostaDoMotor): unknown {
  try {
    return JSON.parse(r.corpo.toString("utf8"));
  } catch {
    return null;
  }
}

export const UUID_DO_MOTOR = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type Conferencia =
  | { ok: true; cnpj: string; codigo: string; conta: string }
  | { ok: false; motivo: MotivoDaChave | "emissor_fora" };

const recusada = (r: RespostaDoMotor | null): MotivoDaChave | "emissor_fora" => {
  if (r?.status === 401) return "chave_recusada";
  if (r?.status === 403) return "conta_parada";
  return "emissor_fora";
};

export const campo = (o: unknown, nome: string): unknown =>
  typeof o === "object" && o !== null ? (o as Record<string, unknown>)[nome] : undefined;

/**
 * A chave é deste CNPJ, do ambiente de testes e está pronta para emitir? Só lê: nada é criado no emissor. Na dúvida,
 * não aprova: uma chave de outro CNPJ emitiria nota em nome de outra empresa.
 */
export async function conferirChaveNoMotor(
  origem: string,
  chave: string,
  cnpjDaLoja: string,
): Promise<Conferencia> {
  const conta = await pedirAoMotor(origem, chave, "/v1/me");
  if (conta?.status !== 200) return { ok: false, motivo: recusada(conta) };
  const situacao = campo(jsonDoMotor(conta), "status");
  if (typeof situacao !== "string") return { ok: false, motivo: "emissor_fora" };
  if (situacao !== "active") return { ok: false, motivo: "conta_parada" };
  // de quem é a chave: a referência da nota só é única dentro da conta
  const dono = campo(jsonDoMotor(conta), "id");
  if (typeof dono !== "string" || !UUID_DO_MOTOR.test(dono))
    return { ok: false, motivo: "emissor_fora" };

  const fiscal = await pedirAoMotor(origem, chave, "/v1/me/config-fiscal");
  if (fiscal?.status !== 200) return { ok: false, motivo: recusada(fiscal) };
  const cadastros = jsonDoMotor(fiscal);
  if (!Array.isArray(cadastros)) return { ok: false, motivo: "emissor_fora" };
  if (cadastros.length === 0) return { ok: false, motivo: "falta_cadastro" };
  // antes da quantidade: a chave tem de ser do ambiente fiscal em vigor. Em homologação (padrão) qualquer cadastro de
  // produção já impede o uso; em produção, qualquer cadastro de teste. A troca só vale com FISCAL_AMBIENTE=producao
  // explícito (ambienteFiscal) E com todas as conferências abaixo passando.
  const ambiente = ambienteFiscal();
  if (cadastros.some((c) => campo(c, "ambiente") !== ambiente))
    return {
      ok: false,
      motivo: ambiente === "producao" ? "chave_de_homologacao" : "chave_de_producao",
    };
  if (cadastros.length > 1) return { ok: false, motivo: "varios_cadastros" };

  const cnpj = campo(cadastros[0], "cnpj_prestador");
  if (typeof cnpj !== "string" || !cnpj) return { ok: false, motivo: "falta_cnpj_no_emissor" };
  if (normalizarCnpj(cnpj) !== cnpjDaLoja) return { ok: false, motivo: "cnpj_diferente" };
  const codigo = campo(cadastros[0], "codigo_tributacao_nacional");
  const limpo = typeof codigo === "string" ? codigoDeServico(codigo) : null;
  if (!limpo) return { ok: false, motivo: "falta_codigo" };
  return { ok: true, cnpj: cnpjDaLoja, codigo: limpo, conta: dono };
}
