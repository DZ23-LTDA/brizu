import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { mesmoRelogio, nomeDoFuso } from "@/lib/loja/fuso-da-loja";
import { diaNaLoja } from "@/lib/shop-clock";

/** O fuso do aparelho de quem está olhando. */
export function fusoDoAparelho(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * O relógio das telas do cliente: o da LOJA (shops.timezone, que chega por client_booked_shops ou por
 * brizu_meus_pacotes). Se a leitura da loja falhou, vale o relógio do aparelho, que ao menos é o que a
 * pessoa tem na mão; nunca Brasília por suposição.
 */
export function fusoDaLojaParaCliente(fuso: string | null | undefined): string {
  return fuso || fusoDoAparelho();
}

/**
 * Para quem está em outro relógio na data do horário: o nome do relógio da loja e a hora no aparelho
 * (com o dia, quando muda). Nulo quando os dois marcam o mesmo: aí a tela não ganha texto nenhum.
 */
export function outroRelogio(
  inicio: string | Date,
  fuso: string,
): { daLoja: string; noAparelho: string } | null {
  const instante = new Date(inicio);
  const aqui = fusoDoAparelho();
  if (Number.isNaN(instante.getTime()) || mesmoRelogio(fuso, aqui, instante)) return null;
  const hora = formatTimeBR(instante, aqui);
  return {
    daLoja: nomeDoFuso(fuso),
    noAparelho:
      diaNaLoja(instante, aqui) === diaNaLoja(instante, fuso)
        ? hora
        : `${formatDateBR(instante, aqui)} às ${hora}`,
  };
}

/**
 * "30/11/2026 às 09:00", com ", horário de Manaus" para quem está em outro relógio. Sem o fuso da loja
 * (a leitura falhou), a hora é a do aparelho e o texto diz isso.
 */
export function quandoNaLoja(inicio: string | Date, fusoDaLoja: string | null | undefined): string {
  const fuso = fusoDaLojaParaCliente(fusoDaLoja);
  const quando = `${formatDateBR(inicio, fuso)} às ${formatTimeBR(inicio, fuso)}`;
  if (!fusoDaLoja) return `${quando}, horário do seu aparelho`;
  const outro = outroRelogio(inicio, fuso);
  return outro ? `${quando}, ${outro.daLoja}` : quando;
}

/** "30/11/2026" no relógio da loja; sem o fuso dela, a data é a do aparelho e o texto diz isso. */
export function dataNaLoja(instante: string | Date, fusoDaLoja: string | null | undefined): string {
  const data = formatDateBR(instante, fusoDaLojaParaCliente(fusoDaLoja));
  return fusoDaLoja ? data : `${data}, data do seu aparelho`;
}
