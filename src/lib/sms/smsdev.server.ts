/**
 * Envio de SMS pela SMS Dev (https://www.smsdev.com.br/envio-sms/): o único
 * ponto do app que fala com o provedor.
 *
 * - POST JSON em https://api.smsdev.com.br/v1/send com `key`, `type: 9` (SMS),
 *   `number` (55 + DDD + número) e `msg`. Cada 160 caracteres é cobrado.
 * - Resposta de sucesso: `situacao: "OK"` (um objeto, ou uma lista com um item
 *   por mensagem).
 * - Falha CONFIRMADA (o SMS não saiu): HTTP 4xx ou todas as mensagens com
 *   `situacao: "ERRO"`. Qualquer outro desfecho é INCERTO (prazo, rede, HTTP
 *   5xx, corpo ilegível ou fora do formato): o pedido pode ter sido aceito e a
 *   resposta, perdida. Quem chama não reenvia um resultado incerto.
 * - Prazo curto e SEM nova tentativa: o Auth espera o hook, e uma segunda
 *   tentativa depois de um prazo estourado pode mandar o SMS duas vezes.
 * - Nada do que sai daqui leva a chave, o número inteiro ou o texto: quem chama
 *   recebe só o motivo.
 */

export const URL_SMSDEV = "https://api.smsdev.com.br/v1/send";
/** O Auth espera no máximo 5 s pelo hook inteiro (banco + provedor). */
export const PRAZO_SMSDEV_MS = 3000;

export type MotivoFalhaSmsDev = "recusado" | "prazo" | "rede" | "servidor" | "resposta";

export type ResultadoSmsDev =
  | { ok: true }
  | { ok: false; motivo: MotivoFalhaSmsDev; incerto: boolean };

export type EnvioSmsDev = {
  chave: string;
  /** 55 + DDD + número, só dígitos. */
  numero: string;
  mensagem: string;
  /** Injetável nos testes (dublê); padrão: o fetch global. */
  fetch?: typeof fetch;
  prazoMs?: number;
};

function situacoes(corpo: unknown): unknown[] {
  const itens = Array.isArray(corpo) ? corpo : [corpo];
  return itens.map((i) =>
    typeof i === "object" && i !== null ? (i as { situacao?: unknown }).situacao : undefined,
  );
}

export async function enviarSmsDev(envio: EnvioSmsDev): Promise<ResultadoSmsDev> {
  const buscar = envio.fetch ?? fetch;
  let resposta: Response;
  try {
    resposta = await buscar(URL_SMSDEV, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        key: envio.chave,
        type: 9,
        number: envio.numero,
        msg: envio.mensagem,
      }),
      signal: AbortSignal.timeout(envio.prazoMs ?? PRAZO_SMSDEV_MS),
      redirect: "error",
    });
  } catch (e) {
    const nome = e instanceof Error ? e.name : "";
    return {
      ok: false,
      motivo: nome === "TimeoutError" || nome === "AbortError" ? "prazo" : "rede",
      incerto: true,
    };
  }
  if (resposta.status >= 400 && resposta.status < 500) {
    return { ok: false, motivo: "recusado", incerto: false };
  }
  if (!resposta.ok) return { ok: false, motivo: "servidor", incerto: true };
  let corpo: unknown;
  try {
    corpo = await resposta.json();
  } catch {
    return { ok: false, motivo: "resposta", incerto: true };
  }
  const s = situacoes(corpo);
  if (s.length === 1 && s[0] === "OK") return { ok: true };
  if (s.length > 0 && s.every((x) => x === "ERRO")) {
    return { ok: false, motivo: "recusado", incerto: false };
  }
  return { ok: false, motivo: "resposta", incerto: true };
}
