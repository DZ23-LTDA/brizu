/**
 * Serviços sugeridos por ramo, para o assistente de configuração da loja.
 *
 * O dono marca os que oferece e ajusta preço e duração; nada é criado sem a
 * escolha dele. Preços são só um ponto de partida (média de mercado em
 * capitais brasileiras, arredondada) e sempre editáveis.
 */
import type { RamoId } from "@/lib/loja/ramos";

export type ServicoSugerido = {
  nome: string;
  /** Minutos. */
  duracao: number;
  /** Reais. */
  preco: number;
};

const s = (nome: string, duracao: number, preco: number): ServicoSugerido => ({
  nome,
  duracao,
  preco,
});

export const SERVICOS_SUGERIDOS: Record<RamoId, readonly ServicoSugerido[]> = {
  barbearia: [
    s("Corte masculino", 30, 45),
    s("Barba", 30, 35),
    s("Corte e barba", 60, 70),
    s("Pezinho / acabamento", 15, 20),
    s("Sobrancelha masculina", 15, 20),
    s("Pigmentação de barba", 30, 40),
  ],
  salao: [
    s("Corte feminino", 60, 90),
    s("Escova", 45, 60),
    s("Coloração", 120, 180),
    s("Mechas / luzes", 180, 350),
    s("Hidratação", 45, 80),
    s("Progressiva", 180, 250),
    s("Penteado", 60, 150),
  ],
  nails: [
    s("Manicure", 45, 35),
    s("Pedicure", 45, 40),
    s("Pé e mão", 90, 70),
    s("Esmaltação em gel", 60, 80),
    s("Alongamento em gel", 120, 180),
    s("Manutenção de alongamento", 90, 120),
  ],
  cilios: [
    s("Extensão de cílios fio a fio", 120, 180),
    s("Volume russo", 150, 250),
    s("Manutenção de cílios", 90, 120),
    s("Lash lifting", 60, 120),
    s("Remoção de extensão", 30, 40),
  ],
  estetica: [
    s("Limpeza de pele", 60, 140),
    s("Peeling", 45, 180),
    s("Drenagem linfática", 60, 120),
    s("Massagem modeladora", 60, 120),
    s("Design de sobrancelha", 45, 60),
    s("Microagulhamento", 60, 250),
  ],
  tattoo: [
    s("Tatuagem pequena", 60, 250),
    s("Tatuagem média (sessão)", 180, 600),
    s("Fechamento (sessão)", 300, 1000),
    s("Orçamento / avaliação", 30, 0),
    s("Piercing", 30, 120),
  ],
  massagem: [
    s("Massagem relaxante", 60, 140),
    s("Massagem terapêutica", 60, 160),
    s("Pedras quentes", 75, 180),
    s("Reflexologia", 45, 100),
    s("Quick massage", 20, 50),
  ],
  maquiagem: [
    s("Maquiagem social", 60, 150),
    s("Maquiagem para noiva", 120, 500),
    s("Maquiagem para formatura", 90, 200),
    s("Automaquiagem (aula)", 120, 250),
  ],
  depilacao: [
    s("Depilação perna inteira", 45, 70),
    s("Depilação virilha", 30, 50),
    s("Depilação axila", 15, 25),
    s("Depilação buço", 10, 15),
    s("Depilação a laser (sessão)", 30, 150),
  ],
  micro: [
    s("Micropigmentação de sobrancelha", 150, 600),
    s("Micropigmentação labial", 150, 700),
    s("Retoque de micropigmentação", 90, 200),
    s("Avaliação", 30, 0),
  ],
  clinica: [
    s("Avaliação estética", 30, 0),
    s("Toxina botulínica", 45, 1200),
    s("Preenchimento labial", 60, 1500),
    s("Bioestimulador de colágeno", 60, 1800),
    s("Skinbooster", 45, 900),
  ],
  podologia: [
    s("Podologia completa", 60, 120),
    s("Unha encravada", 45, 100),
    s("Tratamento de calos", 45, 90),
    s("Órtese ungueal", 45, 120),
  ],
  bronze: [
    s("Bronzeamento natural", 120, 100),
    s("Bronzeamento a jato", 30, 120),
    s("Esfoliação corporal", 45, 80),
  ],
  academia: [
    s("Aula experimental individual", 60, 0),
    s("Pilates (aula individual)", 60, 80),
    s("Personal trainer (sessão)", 60, 120),
    s("Avaliação física", 45, 80),
  ],
  holistico: [
    s("Reiki", 60, 120),
    s("Acupuntura", 60, 150),
    s("Terapia integrativa", 60, 150),
    s("Meditação guiada", 45, 60),
  ],
};

/** "Ex.: Manicure, Pedicure", do ramo principal; sem ramo, não há exemplo. */
export function exemploDeServicos(ramos: readonly string[] | null | undefined): string | undefined {
  const nomes = sugestoesParaRamos(ramos ?? [])
    .slice(0, 2)
    .map((s) => s.nome);
  return nomes.length ? `Ex.: ${nomes.join(", ")}` : undefined;
}

/**
 * Sugestões para a loja, começando pelo ramo principal, sem repetir nome.
 * Ramo desconhecido é ignorado.
 */
export function sugestoesParaRamos(ramos: readonly string[]): ServicoSugerido[] {
  const vistos = new Set<string>();
  const lista: ServicoSugerido[] = [];
  for (const ramo of ramos) {
    for (const servico of SERVICOS_SUGERIDOS[ramo as RamoId] ?? []) {
      const chave = servico.nome.toLowerCase();
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      lista.push(servico);
    }
  }
  return lista;
}
