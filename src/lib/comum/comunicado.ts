/**
 * Comunicado da plataforma (3469): o que o painel, a prévia de /platform/comunicados, a página do cliente e o e-mail têm em
 * comum. O banco decide quem recebe e em que ordem; aqui só se lê, se confere a forma e se escreve a hora no relógio pedido.
 */
import { z } from "zod";
import { formatDateLocal, formatQuando, formatTimeLocal, fusoValido } from "@/lib/comum/datetime";

export const TIPOS_DE_COMUNICADO = ["parada", "manutencao", "contrato", "novidade"] as const;
export type TipoDeComunicado = (typeof TIPOS_DE_COMUNICADO)[number];

export const ROTULO_DO_TIPO: Record<TipoDeComunicado, string> = {
  parada: "Parada",
  manutencao: "Manutenção",
  contrato: "Mudança no plano ou no contrato",
  novidade: "Novidade",
};

/** "Li" registra a leitura; a tela e o e-mail dizem isso com a mesma frase. */
export const LI_NAO_E_ACEITE =
  "Tocar em “Li” só registra que você leu este aviso. Não é aceite da mudança.";

export const formaDoComunicado = z.object({
  id: z.string(),
  tipo: z.enum(TIPOS_DE_COMUNICADO),
  titulo: z.string(),
  texto: z.string(),
  comeca_em: z.string(),
  termina_em: z.string().nullable(),
});
export type Comunicado = z.infer<typeof formaDoComunicado>;

/** Quando acontece, no relógio de quem lê. Novidade não tem hora. */
export function quandoDoComunicado(
  c: Pick<Comunicado, "tipo" | "comeca_em" | "termina_em">,
  fusoDeQuemLe: string,
): string | null {
  const fuso = fusoValido(fusoDeQuemLe);
  if (c.tipo === "novidade") return null;
  if (c.tipo === "contrato" || !c.termina_em)
    return `Vale a partir de ${formatDateLocal(c.comeca_em, fuso)}.`;
  const dia = formatDateLocal(c.comeca_em, fuso);
  if (dia === formatDateLocal(c.termina_em, fuso))
    return `${dia}, das ${formatTimeLocal(c.comeca_em, fuso)} às ${formatTimeLocal(c.termina_em, fuso)}.`;
  return `De ${formatQuando(c.comeca_em, fuso)} até ${formatQuando(c.termina_em, fuso)}.`;
}
