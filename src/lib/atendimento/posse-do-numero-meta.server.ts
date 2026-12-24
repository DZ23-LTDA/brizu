/**
 * Prova de posse do phone_number_id da Meta (B2, migração 20261124003122).
 *
 * De onde vem a posse no modelo de app único da plataforma: o Brizu não guarda um token da plataforma
 * com acesso aos números das lojas. Cada loja informa o token da PRÓPRIA conta comercial (System User do
 * Business dela), e a Graph API só lista os números de um WABA para um token que tenha acesso a ele. Se
 * `GET /{waba_id}/phone_numbers` com o token da loja devolve o phone_number_id, quem salvou administra o
 * WABA e o número está registrado nele. Um id digitado sem esse acesso não passa.
 *
 * O token nunca vai para log, mensagem de erro nem URL: segue só no cabeçalho Authorization, e os
 * motivos de recusa são códigos fixos.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

const GRAPH = "https://graph.facebook.com/v21.0";
const PRAZO_MS = 10_000;
/** páginas de 100 números; um WABA com mais de 500 números não é o caso de uma loja */
const MAX_PAGINAS = 5;
const ID_DA_META = /^\d{5,64}$/;

export type MotivoSemPosse =
  /** faltou o WABA, o token ou o id tem formato inválido (inclusive espaço em volta, de linha antiga) */
  | "dados_incompletos"
  /** a Meta recusou o token (vencido ou revogado) */
  | "token_invalido"
  /**
   * o token não tem a permissão whatsapp_business_management nesse WABA (Graph 10 ou 200 a 299):
   * listar os números exige essa permissão, que enviar não exige
   */
  | "sem_permissao"
  /** o WABA não existe para esse token (Graph 803, ou 100 com subcódigo 33), ou o número não está nele */
  | "nao_pertence"
  /** a Meta não respondeu a tempo ou respondeu com erro dela: nada se conclui */
  | "indisponivel";

export type ResultadoDaPosse =
  | { ok: true; wabaId: string; displayPhoneNumber: string | null }
  | { ok: false; motivo: MotivoSemPosse };

/** O texto para a dona, por motivo (vai para a tela; nunca leva o token). */
export const TEXTO_SEM_POSSE: Record<MotivoSemPosse, string> = {
  dados_incompletos:
    "Para confirmar que o número é da sua empresa, informe o ID do número, o ID da conta comercial (WABA) e o token de acesso.",
  token_invalido:
    "A Meta recusou o token de acesso (vencido ou revogado). Gere um token permanente do System User e salve de novo.",
  sem_permissao:
    "O token não tem a permissão whatsapp_business_management na conta comercial (WABA) deste número. Gere um token do System User com essa permissão e salve de novo.",
  nao_pertence:
    "A Meta não confirmou que este número está na conta comercial informada com este token. Confira o ID do número e o ID da conta comercial (WABA).",
  indisponivel:
    "Não foi possível falar com a Meta agora para confirmar o número. Tente de novo em alguns minutos.",
};

/**
 * O texto para a dona quando o testar derruba a posse (regra b): o número deixou de ser reconhecido na
 * conta comercial salva, as mensagens param de entrar e o que ela faz.
 */
export const TEXTO_POSSE_DEIXOU_DE_CONFERIR =
  "A Meta deixou de reconhecer este número na conta comercial (WABA) salva. Até confirmar de novo, as mensagens dos clientes para este número não entram no atendimento. Se o número mudou de conta comercial, salve as credenciais de novo com o ID da conta (WABA) e o token da conta nova; se não mudou, fale com o suporte.";

/**
 * Regras da posse (a posse é a prova de que o trio SALVO na linha, número, WABA e token, confere na Meta):
 * (a) salvar recusado não derruba a posse: o que falhou foi o que a dona digitou agora, a linha não mudou
 *     e a prova do que está salvo continua de pé;
 * (b) testar com nao_pertence sobre o trio salvo derruba: a Meta disse que ele deixou de conferir, e manter
 *     a posse seria autenticar com prova sabidamente falsa;
 * (c) token vencido, sem permissão, dados faltando ou Meta fora do ar mantêm: não são evidência contra a
 *     propriedade.
 */

/** Erro de quem salva sem conseguir provar a posse: a mensagem já é a da tela. */
export class PosseDoNumeroNaoProvada extends Error {
  constructor(readonly motivo: MotivoSemPosse) {
    super(TEXTO_SEM_POSSE[motivo]);
    this.name = "PosseDoNumeroNaoProvada";
  }
}

/** Texto quando o número já está, com posse, em outra linha (índice único da 003122). */
export const TEXTO_NUMERO_DE_OUTRA_LOJA =
  "Este número já está ligado a outra empresa no Brizu. Se ele é seu, fale com o suporte para liberar.";

export const TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA =
  "Este número já está em outra conexão de WhatsApp desta empresa no Brizu. Remova essa conexão e salve de novo.";

export const TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO =
  "Este número já está em uso no Brizu e não deu para conferir agora onde. Nada foi gravado: tente de novo em alguns minutos; se continuar, fale com o suporte.";

// erros passageiros da Graph API, que chegam também em HTTP 400: limites de chamadas (4, 17, 32, 613,
// 80001 a 80014, 130429) e falha temporária (1, 2). Não dizem nada sobre o número: não derrubam a posse.
// A lista segue a documentação da Meta; não foi conferida contra a Meta real (NOT_VERIFIED).
const CODIGOS_PASSAGEIROS = new Set([
  1,
  2,
  4,
  17,
  32,
  613,
  130429,
  ...Array.from({ length: 14 }, (_, i) => 80001 + i),
]);

type Pagina = {
  data?: Array<{ id?: unknown; display_phone_number?: unknown }>;
  paging?: { next?: unknown };
  error?: { code?: unknown; error_subcode?: unknown };
};

function proximaPagina(next: unknown): string | null {
  if (typeof next !== "string") return null;
  try {
    const url = new URL(next);
    // só segue para a própria Graph API, e sem token na query (ele vai no cabeçalho)
    if (url.protocol !== "https:" || url.hostname !== "graph.facebook.com") return null;
    url.searchParams.delete("access_token");
    return url.toString();
  } catch {
    return null;
  }
}

export async function provarPosseDoNumeroMeta(
  entrada: { phoneNumberId: string; wabaId: string | null | undefined; accessToken: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<ResultadoDaPosse> {
  // sem aparar: os dois caminhos de salvar já gravam o id aparado, e o webhook casa o id por texto
  // exato. Linha antiga com espaço em volta não é dada como provada (não receberia mesmo assim).
  const phoneNumberId = entrada.phoneNumberId;
  const wabaId = (entrada.wabaId ?? "").trim();
  if (!entrada.accessToken || !ID_DA_META.test(phoneNumberId) || !ID_DA_META.test(wabaId)) {
    return { ok: false, motivo: "dados_incompletos" };
  }

  let url: string | null =
    `${GRAPH}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number&limit=100`;
  for (let pagina = 0; url && pagina < MAX_PAGINAS; pagina++) {
    let res: Response;
    let corpo: Pagina;
    try {
      res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${entrada.accessToken}` },
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      corpo = ((await res.json().catch(() => ({}))) ?? {}) as Pagina;
    } catch {
      return { ok: false, motivo: "indisponivel" };
    }
    if (!res.ok) {
      const codigo = typeof corpo.error?.code === "number" ? corpo.error.code : null;
      if (
        res.status >= 500 ||
        res.status === 429 ||
        (codigo !== null && CODIGOS_PASSAGEIROS.has(codigo))
      ) {
        return { ok: false, motivo: "indisponivel" };
      }
      // só com o erro da Graph: um 401 sem ele (proxy, gateway) não diz nada do token
      if (codigo === 190 || codigo === 463 || codigo === 467) {
        return { ok: false, motivo: "token_invalido" };
      }
      // recusa definitiva só com o erro da Graph reconhecido: sem permissão para este token (10, 200
      // a 299) ou WABA inexistente para ele (803, ou 100 com subcódigo 33). HTTP 404 sem erro da
      // Graph (proxy, rota), 100 sem esse subcódigo e código desconhecido não derrubam a posse de
      // ninguém: não se concluiu nada.
      if (codigo === 10 || (codigo !== null && codigo >= 200 && codigo <= 299)) {
        return { ok: false, motivo: "sem_permissao" };
      }
      if (codigo === 803 || (codigo === 100 && corpo.error?.error_subcode === 33)) {
        return { ok: false, motivo: "nao_pertence" };
      }
      return { ok: false, motivo: "indisponivel" };
    }
    // 200 com corpo fora do formato (proxy, página de erro): não se conclui nada
    if (!Array.isArray(corpo.data)) return { ok: false, motivo: "indisponivel" };
    const achado = corpo.data.find((n) => n?.id === phoneNumberId);
    if (achado) {
      return {
        ok: true,
        wabaId,
        displayPhoneNumber:
          typeof achado.display_phone_number === "string" ? achado.display_phone_number : null,
      };
    }
    const proxima = corpo.paging?.next;
    url = proximaPagina(proxima);
    // havia próxima página, mas fora da Graph API (ou malformada): não se concluiu nada
    if (proxima != null && url === null) return { ok: false, motivo: "indisponivel" };
  }
  // acabaram as páginas sem achar: não pertence. Parou no limite de páginas com mais por ler: não
  // se concluiu (não derruba a posse de quem já tinha)
  return { ok: false, motivo: url ? "indisponivel" : "nao_pertence" };
}

/** 23505 da chave (shop_id, kind, provider): outra gravação criou a linha desta loja antes. */
export function ehLinhaDaLojaJaCriada(erro: { code?: string | null; message?: string } | null) {
  return (
    erro?.code === "23505" &&
    /integration_providers_shop_id_kind_provider_key/.test(erro.message ?? "")
  );
}

/**
 * Depois do 23505 do índice do número (que vale para qualquer conexão de WhatsApp, de qualquer
 * provedor), onde o número já está. Só lê linhas desta loja: nada da outra loja chega à tela.
 * - linha_da_meta_desta_loja: outra aba criou a linha da Meta enquanto a Meta respondia (duplo
 *   clique no primeiro salvar); tentar de novo resolve.
 * - outra_conexao_desta_loja: o número está numa conexão de outro provedor desta loja; tentar de
 *   novo não resolve, a dona precisa remover aquela conexão (desligar mantém o número na linha, e o
 *   índice vale também para conexões desligadas).
 * - outra_loja: o número está numa linha de outra loja (a segunda leitura só confere se ela existe;
 *   nada dela volta).
 * - colisao_desfeita: nenhuma linha tem mais o número (quem colidiu foi removido ou mudou no meio);
 *   tentar de novo resolve, e não se acusa outra empresa sem uma linha que sustente.
 * - nao_conferido: uma das leituras falhou; não dá para afirmar nada, e o erro vai para o log.
 */
export type OndeEstaONumero =
  | "linha_da_meta_desta_loja"
  | "outra_conexao_desta_loja"
  | "outra_loja"
  | "colisao_desfeita"
  | "nao_conferido";

export async function ondeEstaONumeroRepetido(
  admin: SupabaseClient<Database>,
  shopId: string,
  phoneNumberId: string,
  excetoId: string | null,
): Promise<OndeEstaONumero> {
  let consulta = admin
    .from("integration_providers")
    .select("provider")
    .eq("shop_id", shopId)
    .eq("kind", "whatsapp")
    .eq("config->>phone_number_id", phoneNumberId);
  if (excetoId) consulta = consulta.neq("id", excetoId);
  const { data, error } = await consulta;
  if (error) {
    logger.error("[whatsapp] releitura do número repetido falhou", { shopId, erro: error.message });
    return "nao_conferido";
  }
  const linhas = (data ?? []) as { provider: string | null }[];
  if (linhas.some((l) => l.provider === "cloud_api")) return "linha_da_meta_desta_loja";
  if (linhas.length > 0) return "outra_conexao_desta_loja";
  const fora = await admin
    .from("integration_providers")
    .select("id")
    .eq("kind", "whatsapp")
    .eq("config->>phone_number_id", phoneNumberId)
    .neq("shop_id", shopId)
    .limit(1);
  if (fora.error) {
    logger.error("[whatsapp] releitura do número repetido falhou", {
      shopId,
      erro: fora.error.message,
    });
    return "nao_conferido";
  }
  return (fora.data ?? []).length > 0 ? "outra_loja" : "colisao_desfeita";
}

/** O texto que a dona vê para cada desfecho; o do duplo clique é o "tente de novo" de quem chama. */
export function textoDoNumeroRepetido(onde: OndeEstaONumero, textoTenteDeNovo: string): string {
  switch (onde) {
    case "linha_da_meta_desta_loja":
    case "colisao_desfeita":
      return textoTenteDeNovo;
    case "outra_conexao_desta_loja":
      return TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA;
    case "outra_loja":
      return TEXTO_NUMERO_DE_OUTRA_LOJA;
    case "nao_conferido":
      return TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO;
    default: {
      // desfecho novo sem texto: o tsc acusa aqui; em execução, nunca acusar outra empresa à toa
      const semTexto: never = onde;
      void semTexto;
      return TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO;
    }
  }
}

/** O erro do Postgres/PostgREST é a violação do índice único do número (23505)? */
export function ehNumeroDeOutraLoja(erro: { code?: string | null; message?: string } | null) {
  return (
    erro?.code === "23505" &&
    /integration_providers_whatsapp_phone_number_id_unico/.test(erro.message ?? "")
  );
}
