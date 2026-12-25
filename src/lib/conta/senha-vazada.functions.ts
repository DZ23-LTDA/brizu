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

/** Os finais de hash vazados para o prefixo; null = não deu para conferir. */
export const finaisDeSenhaVazada = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ prefixo: z.string().regex(/^[0-9A-F]{5}$/) }).parse(d))
  .handler(async ({ data }): Promise<string[] | null> => {
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(
      `senha-vazada:${getClientIp(getRequest())}`,
      LIMITE,
      JANELA_S,
    );
    if (!limite.allowed) return null;
    try {
      const resposta = await fetch(`https://api.pwnedpasswords.com/range/${data.prefixo}`, {
        // enchimento: o tamanho da resposta não denuncia o prefixo (linhas de enchimento têm contagem 0)
        headers: { "Add-Padding": "true" },
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
      const linhas = [...(await resposta.text()).matchAll(/^([0-9A-F]{35}):(\d+)\r?$/gm)];
      // todo prefixo tem centenas de linhas: nenhuma é resposta de outra coisa no caminho
      if (!linhas.length) throw new Error("resposta sem linhas");
      return linhas.filter(([, , vezes]) => Number(vezes) > 0).map(([, final]) => final!);
    } catch (e) {
      logger.warn("[senha] conferência de vazamento indisponível", {
        erro: e instanceof Error ? e.name : "desconhecido",
      });
      return null;
    }
  });
