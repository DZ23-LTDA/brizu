/*
 * O artigo é agendado por DIA: quem publica é a rotina brizu-blog, uma vez por dia às 11:00 UTC, que são 8h em
 * Brasília. Se ela falhar num dia, o artigo sai no seguinte.
 */
import { hojeNoFuso } from "@/lib/agenda/expediente/feriados-agenda";
import { addLocalDays, zonedLocalEpoch } from "@/lib/agenda/motor/tempo-da-loja";
import { DEFAULT_TZ } from "@/lib/comum/datetime";

/** A função do banco só agenda o que está a mais de um minuto. */
const FOLGA_MS = 60_000;

export const AVISO_DO_AGENDAMENTO = "Sai no dia escolhido, às 8h (horário de Brasília).";

/** O instante em que o artigo daquele dia sai, ou null para data que não se lê. */
export function instanteDoDia(dia: string): number | null {
  return zonedLocalEpoch(dia, "08:00", DEFAULT_TZ);
}

export function diaEmBrasilia(quando: Date): string {
  return hojeNoFuso(DEFAULT_TZ, quando);
}

export function aindaDaParaAgendar(dia: string, agora: number = Date.now()): boolean {
  const instante = instanteDoDia(dia);
  return instante !== null && instante > agora + FOLGA_MS;
}

export function primeiroDiaPossivel(agora: number = Date.now()): string {
  const hoje = diaEmBrasilia(new Date(agora));
  return aindaDaParaAgendar(hoje, agora) ? hoje : addLocalDays(hoje, 1);
}

/** Passado ou agora publica na hora; no futuro, só o instante em que a rotina de um dia passa. */
export function horaQueARotinaCumpre(quando: string, agora: number = Date.now()): boolean {
  const instante = Date.parse(quando);
  return (
    instante <= agora + FOLGA_MS || instante === instanteDoDia(diaEmBrasilia(new Date(instante)))
  );
}
