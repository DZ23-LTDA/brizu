/**
 * Senha que já apareceu em vazamento (R64-A). O navegador calcula o SHA-1 da senha e manda para cá SÓ os
 * 5 primeiros caracteres; o servidor busca na Pwned Passwords os finais que começam assim (centenas por
 * prefixo) e devolve a lista, e a comparação acontece no navegador. Nem a senha nem o hash inteiro saem
 * do aparelho, e o serviço de fora não vê o endereço de quem perguntou.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";

const LIMITE = 40;
const JANELA_S = 600;
const PRAZO_MS = 2500;
const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAXIMO = 200;

/** As respostas recentes, só por prefixo: nada liga a consulta a uma pessoa. */
const cache = new Map<string, { finais: string[]; ate: number }>();

function guardar(prefixo: string, finais: string[]) {
  // cheio: sai o mais antigo
  if (cache.size >= CACHE_MAXIMO) cache.delete(cache.keys().next().value!);
  cache.set(prefixo, { finais, ate: Date.now() + CACHE_MS });
}

/** Os finais de hash vazados para o prefixo; null = não deu para conferir. */
export const finaisDeSenhaVazada = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ prefixo: z.string().regex(/^[0-9A-F]{5}$/) }).parse(d))
  .handler(async ({ data }): Promise<string[] | null> => {
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    // um prazo só para o banco e o serviço de fora: quem espera é a pessoa
    const prazo = AbortSignal.timeout(PRAZO_MS);
    const limite = await checkRateLimit(
      `senha-vazada:${getClientIp(getRequest())}`,
      LIMITE,
      JANELA_S,
      prazo,
    );
    if (!limite.allowed) {
      logger.warn(
        "[senha] conferência de vazamento pulada: limite de consultas ou banco sem resposta",
      );
      return null;
    }
    const guardado = cache.get(data.prefixo);
    if (guardado && guardado.ate > Date.now()) return guardado.finais;
    cache.delete(data.prefixo);
    try {
      const resposta = await fetch(`https://api.pwnedpasswords.com/range/${data.prefixo}`, {
        // enchimento: o tamanho da resposta não denuncia o prefixo (linhas de enchimento têm contagem 0)
        headers: { "Add-Padding": "true" },
        signal: prazo,
      });
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      const linhas = [...(await resposta.text()).matchAll(/^([0-9A-F]{35}):(\d+)\r?$/gm)];
      // todo prefixo tem centenas de linhas: nenhuma é resposta de outra coisa no caminho
      if (!linhas.length) throw new Error("resposta sem linhas");
      const finais = linhas.filter(([, , vezes]) => Number(vezes) > 0).map(([, final]) => final!);
      guardar(data.prefixo, finais);
      return finais;
    } catch (e) {
      logger.warn("[senha] conferência de vazamento indisponível", {
        erro: e instanceof Error ? e.name : "desconhecido",
      });
      return null;
    }
  });
