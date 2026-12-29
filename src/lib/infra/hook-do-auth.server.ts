/**
 * O que os ganchos do Supabase Auth (SMS e e-mail) têm em comum: ler o corpo com teto e prazo, conferir a assinatura e responder de um
 * jeito que o Auth entende. Ele só repassa a mensagem à tela quando a resposta é 200 com `{"error":{"http_code","message"}}`; qualquer
 * outro status vira um erro genérico (supabase/auth v2.197, internal/hooks/hookshttp).
 */
import { conferirAssinaturaStandardWebhooks } from "@/lib/seguranca/assinatura.server";

/** Orçamento do gancho inteiro: o Auth desiste em 5 s. */
export const ORCAMENTO_MS = 4500;
const TAMANHO_MAXIMO_CORPO = 64 * 1024;

/** Erro que o Auth repassa à tela: 200 com o corpo de erro do hook. */
export function erroParaATela(httpCode: number, mensagem: string): Response {
  return Response.json({ error: { http_code: httpCode, message: mensagem } }, { status: 200 });
}

/** Recusa do próprio pedido (só um atacante ou um defeito vê). */
export function recusa(status: number): Response {
  return Response.json({ error: { http_code: status, message: "pedido recusado" } }, { status });
}

/** O corpo assinado, a recusa pronta, ou "sem_segredo" quando o segredo configurado não serve. */
export async function lerPedidoDoAuth(
  request: Request,
  segredo: string,
  restante: () => number,
  agoraMs?: number,
): Promise<{ texto: string } | { resposta: Response } | "sem_segredo"> {
  const texto = await lerCorpoLimitado(request, restante);
  if (texto === "grande") return { resposta: recusa(413) };
  if (texto === "lento") return { resposta: recusa(408) };
  if (texto === "invalido") return { resposta: recusa(400) };

  const assinatura = conferirAssinaturaStandardWebhooks(
    texto,
    {
      id: request.headers.get("webhook-id"),
      timestamp: request.headers.get("webhook-timestamp"),
      assinatura: request.headers.get("webhook-signature"),
    },
    segredo,
    agoraMs,
  );
  if (assinatura === "sem_segredo") return "sem_segredo";
  return assinatura === "ok" ? { texto } : { resposta: recusa(401) };
}

/**
 * Lê o corpo em pedaços e para assim que passa do máximo (sem Content-Length,
 * como no envio em pedaços, o corpo inteiro nunca fica na memória). UTF-8
 * inválido devolve "invalido". Conta bytes, não caracteres.
 */
async function lerCorpoLimitado(
  request: Request,
  restante: () => number,
): Promise<string | "grande" | "invalido" | "lento"> {
  const declarado = Number(request.headers.get("content-length") ?? "0");
  if (declarado > TAMANHO_MAXIMO_CORPO) return "grande";
  if (!request.body) return "";
  const leitor = request.body.getReader();
  const pedacos: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    // cada pedaço dentro do orçamento: quem manda o corpo devagar não prende o servidor
    let cronometro: ReturnType<typeof setTimeout> | undefined;
    const esgotou = new Promise<"lento">((fim) => {
      cronometro = setTimeout(() => fim("lento"), Math.max(0, restante()));
    });
    let lido: ReadableStreamReadResult<Uint8Array> | "lento";
    try {
      lido = await Promise.race([leitor.read(), esgotou]).finally(() => clearTimeout(cronometro));
    } catch {
      // conexão cortada no meio do corpo: pedido inválido, não erro do servidor
      await leitor.cancel().catch(() => undefined);
      return "invalido";
    }
    if (lido === "lento") {
      await leitor.cancel().catch(() => undefined);
      return "lento";
    }
    const { done, value } = lido;
    if (done) break;
    total += value.byteLength;
    if (total > TAMANHO_MAXIMO_CORPO) {
      await leitor.cancel().catch(() => undefined);
      return "grande";
    }
    pedacos.push(value);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pedacos));
  } catch {
    return "invalido";
  }
}
