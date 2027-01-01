/**
 * Palavras que só servem a alguns ramos. Um texto montado para um ramo não pode trazer palavra da qual ele não
 * está na lista de donos.
 */
import { RAMO_IDS, type RamoId } from "@/lib/loja/ramos";

const PALAVRAS: ReadonlyArray<readonly [RegExp, readonly RamoId[]]> = [
  [/barbearia|barbeir|\bbarbas?\b|navalha|pezinho|💈/i, ["barbearia"]],
  [/\bsal(ão|ões)\b|\bescovas?\b|\bmechas?\b|\bprogressivas?\b|penteado|coloração/i, ["salao"]],
  [/\bcortes?\b|\bcortar\b|cabelo|cabelei|\bcadeiras?\b|✂/i, ["barbearia", "salao"]],
  [/manicure|pedicure|esmalta/i, ["nails"]],
  [/\bunhas?\b/i, ["nails", "podologia"]],
  [/cílios|\blash/i, ["cilios"]],
  [/maquia/i, ["maquiagem"]],
  [/depila|virilha/i, ["depilacao"]],
  [/micropigment/i, ["micro"]],
  // "bronze" sozinho é nível da fidelidade
  [/bronzea/i, ["bronze"]],
  [/tatua|tattoo|piercing/i, ["tattoo"]],
  [/peeling|drenagem|limpeza de pele/i, ["estetica"]],
  [/botul[ií]nica|preenchimento|harmoniza/i, ["clinica"]],
  [/podolog|\bcalos?\b/i, ["podologia"]],
  [/pedras quentes|quick massage/i, ["massagem"]],
  [/massag/i, ["massagem", "estetica"]],
  [/pilates|\bpersonal\b|\btreinos?\b|\balun[oa]s?\b|\bacademia/i, ["academia"]],
  [/reiki|acupuntura/i, ["holistico"]],
  [/sobrancelha/i, ["barbearia", "cilios", "estetica", "micro"]],
  [/\bpacientes?\b/i, ["clinica", "podologia"]],
  [/\bclínicas?\b/i, ["clinica"]],
  [/\bconsultório/i, ["podologia"]],
];

/** As palavras de `texto` que não são de nenhum dos `ramos`. */
export const palavrasDeOutroRamo = (texto: string, ramos: readonly RamoId[]): string[] =>
  PALAVRAS.flatMap(([palavra, donos]) => {
    const achada = donos.some((d) => ramos.includes(d)) ? null : palavra.exec(texto);
    return achada ? [achada[0]] : [];
  });

/** Cada ramo tem palavra própria na lista: um ramo novo sem entrada aqui passaria sem conferência. */
export const RAMOS_SEM_PALAVRA = RAMO_IDS.filter((id) => !PALAVRAS.some(([, d]) => d.includes(id)));
