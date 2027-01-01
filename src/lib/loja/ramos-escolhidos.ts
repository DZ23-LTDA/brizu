import { z } from "zod";

import { RAMO_IDS, RAMOS, type RamoId } from "@/lib/loja/ramos";

/** Os ramos que alguém escolheu para um estabelecimento, o principal primeiro. Nenhum caminho cria sem isto. */
export const RamosEscolhidos = z
  .array(z.enum(RAMO_IDS))
  .min(1)
  .max(RAMO_IDS.length)
  .transform((ramos) => [...new Set(ramos)]);

export const ERRO_SEM_RAMO = "Marque ao menos um ramo de atividade.";

/** Página aberta antes de o ramo ser obrigatório: ela não manda o campo, e quem usa lê o que fazer. */
export const ERRO_PAGINA_ANTIGA =
  "Esta página mudou. Atualize a página para escolher o ramo e continuar.";

export function lerComRamos<T extends z.ZodType>(esquema: T, dados: unknown): z.output<T> {
  if ((dados as { ramos?: unknown } | null)?.ramos === undefined)
    throw new Error(ERRO_PAGINA_ANTIGA);
  return esquema.parse(dados);
}

const normal = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

const POR_TEXTO = new Map<string, RamoId>(
  RAMOS.flatMap((r) => [r.id, r.nome].map((t) => [normal(t), r.id] as const)),
);

/**
 * Os ramos de uma célula de planilha: id ou nome, separados por ponto e vírgula, vírgula ou barra. Célula vazia ou com
 * um nome desconhecido devolve null: quem importa recusa a linha, em vez de adivinhar.
 */
export function ramosDoTexto(texto: string | null | undefined): RamoId[] | null {
  const ids = (texto ?? "")
    .split(/[;,|/]/)
    .filter((p) => p.trim())
    .map((p) => POR_TEXTO.get(normal(p)));
  if (ids.length === 0 || ids.includes(undefined)) return null;
  return [...new Set(ids as RamoId[])];
}
