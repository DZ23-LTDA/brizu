import { instanteNaLoja } from "@/lib/shop-clock";

type HoraDoModelo =
  | { ok: true; instante: Date }
  | { ok: false; error: "invalid_datetime" | "fuso_da_loja"; message: string };

const FORMATO =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * O horário que o modelo de IA pede, conferido com o relógio da loja. O modelo tende a escrever
 * "-03:00" por costume: numa loja de Manaus, "10:00-03:00" seria 09:00 lá, e a Sofia marcaria a
 * hora errada sem ninguém notar. Por isso:
 *  - em UTC ("Z", como list_availability devolve): vale o instante;
 *  - sem deslocamento: é a hora do relógio da loja;
 *  - com deslocamento: só vale se for o da loja; senão volta o erro, com o que fazer.
 */
export function horaDoModelo(texto: string, fuso: string): HoraDoModelo {
  const invalida = {
    ok: false,
    error: "invalid_datetime",
    message: "Data ou hora inválida. Use o starts_at devolvido por list_availability.",
  } as const;
  const partes = FORMATO.exec(texto.trim());
  if (!partes) return invalida;
  const [, dia, hora, deslocamento] = partes as unknown as [string, string, string, string?];
  const escrito = new Date(`${dia}T${hora}:00${deslocamento ?? "Z"}`);
  if (Number.isNaN(escrito.getTime())) return invalida;
  if (deslocamento?.toUpperCase() === "Z") return { ok: true, instante: escrito };
  const naLoja = instanteNaLoja(dia, hora, fuso);
  if (deslocamento && naLoja.getTime() !== escrito.getTime())
    return {
      ok: false,
      error: "fuso_da_loja",
      message: `O deslocamento não é o da loja (${fuso}). Use o starts_at devolvido por list_availability, sem mudar nada.`,
    };
  return { ok: true, instante: naLoja };
}
