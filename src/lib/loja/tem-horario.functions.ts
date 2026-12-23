/**
 * "Tem horário" das lojas da página da vitrine (R57 F2): o navegador manda os ids da página que já
 * recebeu da busca (até 24), o serviço escolhido e o dia, e recebe por loja só `{ tem, primeiro }`.
 * A regra e o custo estão em `tem-horario.server.ts`.
 *
 * Baldes do limite (contam o PEDIDO, nunca a loja: id inventado não abre balde):
 *  - por rede do IP (120 / 5 min; IPv6 pelo /64): o IP vem do header que o NOSSO proxy grava;
 *  - sem IP (1.200 / 5 min): todos dividem um balde mais largo;
 *  - global (3.000 / 5 min): teto de custo do motor no site todo.
 * O balde individual vem antes: quem estourou o próprio limite não gasta o global de todo mundo.
 * Contador fora do ar = pedido recusado (o rótulo some; o agendamento não depende dele).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  diaNaJanela,
  MAX_LOJAS_POR_PEDIDO,
  normalizarServico,
  type TemHorario,
} from "@/lib/loja/tem-horario";
import type { RateLimitResult } from "@/lib/infra/rate-limit.server";

export const JANELA_DO_LIMITE_S = 300;
export const TETO_POR_REDE = 120;
export const TETO_SEM_IP = 1_200;
export const TETO_GLOBAL = 3_000;

export const entradaTemHorario = z.object({
  shopIds: z.array(z.string().uuid()).min(1).max(MAX_LOJAS_POR_PEDIDO),
  // sem curingas e com pelo menos 2 letras (normalizarServico): "%" ou "a" não viram "todos"
  servico: z
    .string()
    .max(100)
    .refine((v) => normalizarServico(v) !== "", "servico_invalido"),
  dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

type Contador = (chave: string, teto: number, janela: number) => Promise<RateLimitResult>;

/**
 * Quais baldes o pedido gasta, em ordem. Recusado devolve em quantos segundos tentar de novo
 * (o Retry-After do 429); liberado devolve `null`. Exportado para o teste.
 */
export async function recusadoPeloLimiteDaVitrine(
  ip: string,
  rede: string,
  contar: Contador,
): Promise<number | null> {
  // o IP é o do header que o NOSSO proxy grava (getClientIp), não um que o cliente escolha
  const semIp = !rede || ip === "unknown";
  try {
    const individual = semIp
      ? await contar("tem-horario:ip-desconhecido", TETO_SEM_IP, JANELA_DO_LIMITE_S)
      : await contar(`tem-horario:${rede}`, TETO_POR_REDE, JANELA_DO_LIMITE_S);
    if (!individual.allowed) return Math.max(1, individual.retryAfter);
    const global = await contar("tem-horario:global", TETO_GLOBAL, JANELA_DO_LIMITE_S);
    return global.allowed ? null : Math.max(1, global.retryAfter);
  } catch {
    // contador que lança (o checkRateLimit não lança, mas outro poderia): recusa, como fora do ar
    return 60;
  }
}

type Consulta = {
  consultar: (p: z.infer<typeof entradaTemHorario>) => Promise<TemHorario[]>;
};

/** Erros da consulta que são do pedido (dia fora da janela etc.): 400, não 500. */
const ERROS_DO_PEDIDO = new Set(["dia_invalido", "servico_invalido", "lojas_invalidas"]);

/**
 * O pedido inteiro, sem servidor (exportado para o teste): entrada errada (mais de 24 lojas, id
 * que não é uuid, dia fora da janela) recusa o pedido INTEIRO com 400, antes de gastar o limite e
 * sem cortar nada em silêncio; limite estourado, 429; senão, a resposta.
 */
export async function atenderPedido(
  valor: unknown,
  ctx: {
    ip: string;
    rede: string;
    contar: Contador;
    consulta: () => Promise<Consulta>;
    status: (codigo: number) => void;
    cabecalho: (nome: string, valor: string) => void;
    agora?: () => number;
  },
): Promise<{ dia: string; lojas: TemHorario[] }> {
  const entrada = entradaTemHorario.safeParse(valor);
  // o dia (calendário e janela hoje..hoje+30) também é conferido ANTES de gastar o limite
  if (!entrada.success || !diaNaJanela(entrada.data.dia, (ctx.agora ?? Date.now)())) {
    ctx.status(400);
    throw new Error("pedido_invalido");
  }
  const espera = await recusadoPeloLimiteDaVitrine(ctx.ip, ctx.rede, ctx.contar);
  if (espera !== null) {
    ctx.status(429);
    ctx.cabecalho("Retry-After", String(espera));
    throw new Error("rate_limit_exceeded");
  }
  try {
    const lojas = await (await ctx.consulta()).consultar(entrada.data);
    return { dia: entrada.data.dia, lojas };
  } catch (erro) {
    if (erro instanceof Error && ERROS_DO_PEDIDO.has(erro.message)) {
      ctx.status(400);
      throw new Error("pedido_invalido");
    }
    throw erro;
  }
}

// a PROMESSA é guardada (não o objeto): pedidos juntos no início do processo dividem uma só
// consulta, com um só cache, um só orçamento e uma só fila
let consulta: Promise<Consulta> | null = null;

export const consultarTemHorario = createServerFn({ method: "POST" })
  // a conferência é a do atenderPedido, que responde 400 (o validador daria 500)
  .validator((value: unknown) => value)
  .handler(async ({ data }): Promise<{ dia: string; lojas: TemHorario[] }> => {
    const { getRequest, setResponseHeader, setResponseStatus } =
      await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const { redeDoIp } = await import("@/lib/agenda/expediente/limite-de-horarios.server");
    const ip = getClientIp(getRequest());
    return atenderPedido(data, {
      ip,
      rede: redeDoIp(ip),
      contar: checkRateLimit,
      status: setResponseStatus,
      cabecalho: setResponseHeader,
      consulta: () =>
        (consulta ??= import("@/lib/loja/tem-horario.server")
          .then((m) => m.criarConsultaTemHorario(m.dependenciasReais()))
          .catch((erro: unknown) => {
            consulta = null; // falha ao carregar: o próximo pedido tenta de novo
            throw erro;
          })),
    });
  });
