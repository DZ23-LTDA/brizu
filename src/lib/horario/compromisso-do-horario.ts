/**
 * O horário do link como compromisso de calendário e como rota no mapa. O link
 * só devolve endereço escrito (sem coordenada): a rota sai do endereço.
 */
import type { Compromisso } from "@/lib/agenda/expediente/calendario";
import { contatosDaLoja, enderecoEscrito } from "@/lib/loja/contato-loja";
import type { HorarioDoLink } from "@/lib/link-do-horario";

export function enderecoDoHorario(h: HorarioDoLink): string {
  return enderecoEscrito({
    address: h.endereco,
    neighborhood: h.bairro,
    city: h.cidade,
    state: h.uf,
  });
}

export function rotaDoHorario(h: HorarioDoLink): string | null {
  return contatosDaLoja({
    address: h.endereco,
    neighborhood: h.bairro,
    city: h.cidade,
    state: h.uf,
  }).rota;
}

export function compromissoDoHorario(h: HorarioDoLink, quando: string): Compromisso | null {
  const inicio = new Date(h.inicio);
  const fim = new Date(h.fim);
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fim.getTime()) || fim <= inicio) return null;
  const servico = h.servico ?? "Serviço";
  const com = h.profissional ? ` com ${h.profissional}` : "";
  return {
    // estável por horário: salvar duas vezes não duplica no calendário
    id: `${h.slug}-${inicio.toISOString()}`,
    titulo: `${servico}${com} — ${h.loja}`,
    inicio,
    fim,
    local: enderecoDoHorario(h),
    detalhes: `${servico}${com}, ${quando}. Agendado pelo Brizu.`,
    fuso: h.fuso,
  };
}
