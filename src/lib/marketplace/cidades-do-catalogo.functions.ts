/**
 * Sugestões de cidade para o campo "Sua cidade" de /sou-cliente (R58 F0.2a).
 *
 * O navegador manda o que a pessoa digitou e recebe até 8 pares estado + cidade. Nunca a
 * lista inteira, nunca quantidades.
 *
 * Privacidade do texto digitado: chega só no corpo do POST (nunca na URL), não é gravado e
 * não entra em log: esta função não registra nada (a falha da leitura das cidades é
 * registrada pelo cache, que não conhece o pedido). O teste
 * tests/unit/cidades-do-catalogo-sugestoes.test.ts confere que nenhum registrador o recebe.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { RateLimitResult } from "@/lib/infra/rate-limit.server";
import {
  sugerirCidades,
  type CidadeAgrupada,
  type CidadeDoCatalogo,
} from "@/lib/marketplace/cidades-do-catalogo";

const JANELA_DO_LIMITE_S = 300;
const TETO_POR_IP = 120;
const TETO_SEM_IP = 600;
const TETO_GLOBAL = 6000;

const entradaSchema = z.object({
  texto: z.string().trim().min(2).max(60),
  uf: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .optional(),
});

/**
 * "limite": este navegador (ou o site) passou do ritmo; "indisponivel": não há lista de
 * cidades para consultar agora. Nos dois a tela segue aceitando "Nome, UF" com Enter.
 */
export type SugestoesDeCidade = {
  estado: "ok" | "limite" | "indisponivel";
  cidades: CidadeDoCatalogo[];
};

type Dependencias = {
  ip: string;
  contar: (chave: string, teto: number, janela: number) => Promise<RateLimitResult>;
  cidades: () => Promise<CidadeAgrupada[]>;
};

/**
 * A resposta de um pedido de sugestões. Baldes na mesma ordem do "perto de mim": o
 * individual antes do global, para quem já estourou o próprio limite não gastar o do site.
 * Exportada para o teste.
 */
export async function responderSugestoes(
  entrada: z.infer<typeof entradaSchema>,
  { ip, contar, cidades }: Dependencias,
): Promise<SugestoesDeCidade> {
  try {
    const individual =
      ip === "unknown"
        ? await contar("cidades-do-catalogo:ip-desconhecido", TETO_SEM_IP, JANELA_DO_LIMITE_S)
        : await contar(`cidades-do-catalogo:${ip}`, TETO_POR_IP, JANELA_DO_LIMITE_S);
    if (!individual.allowed) return { estado: "limite", cidades: [] };
    const global = await contar("cidades-do-catalogo:global", TETO_GLOBAL, JANELA_DO_LIMITE_S);
    if (!global.allowed) return { estado: "limite", cidades: [] };
  } catch {
    // contador que lança: recusa, como contador fora do ar (o checkRateLimit já responde assim)
    return { estado: "limite", cidades: [] };
  }
  try {
    return { estado: "ok", cidades: sugerirCidades(await cidades(), entrada.texto, entrada.uf) };
  } catch {
    // sem lista (leitura lenta ou falhando): o cache já registrou a causa
    return { estado: "indisponivel", cidades: [] };
  }
}

export const buscarSugestoesDeCidade = createServerFn({ method: "POST" })
  .validator((value: unknown) => entradaSchema.parse(value))
  .handler(async ({ data }): Promise<SugestoesDeCidade> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const { cidadesDoCatalogo } = await import("@/lib/marketplace/cidades-do-catalogo.server");
    return responderSugestoes(data, {
      ip: getClientIp(getRequest()),
      contar: checkRateLimit,
      cidades: cidadesDoCatalogo,
    });
  });
