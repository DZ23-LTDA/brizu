/**
 * Serviços sugeridos por ramo, para o assistente de configuração e a tela de Serviços vazia.
 *
 * Só nome e duração: o preço é de quem atende, e nada é criado sem a escolha da pessoa.
 */
import { ramoPrincipal, type RamoId } from "@/lib/loja/ramos";

export type ServicoSugerido = {
  nome: string;
  /** Minutos. */
  duracao: number;
};

const s = (nome: string, duracao: number): ServicoSugerido => ({ nome, duracao });

export const SERVICOS_SUGERIDOS: Record<RamoId, readonly ServicoSugerido[]> = {
  barbearia: [
    s("Corte masculino", 30),
    s("Barba", 30),
    s("Corte e barba", 60),
    s("Pezinho / acabamento", 15),
    s("Sobrancelha masculina", 15),
    s("Pigmentação de barba", 30),
  ],
  salao: [
    s("Corte feminino", 60),
    s("Escova", 45),
    s("Coloração", 120),
    s("Mechas / luzes", 180),
    s("Hidratação", 45),
    s("Progressiva", 180),
    s("Penteado", 60),
  ],
  nails: [
    s("Manicure", 45),
    s("Pedicure", 45),
    s("Pé e mão", 90),
    s("Esmaltação em gel", 60),
    s("Alongamento em gel", 120),
    s("Manutenção de alongamento", 90),
  ],
  cilios: [
    s("Extensão de cílios fio a fio", 120),
    s("Volume russo", 150),
    s("Manutenção de cílios", 90),
    s("Lash lifting", 60),
    s("Remoção de extensão", 30),
  ],
  estetica: [
    s("Limpeza de pele", 60),
    s("Peeling", 45),
    s("Drenagem linfática", 60),
    s("Massagem modeladora", 60),
    s("Design de sobrancelha", 45),
    s("Microagulhamento", 60),
  ],
  tattoo: [
    s("Tatuagem pequena", 60),
    s("Tatuagem média (sessão)", 180),
    s("Fechamento (sessão)", 300),
    s("Orçamento / avaliação", 30),
    s("Piercing", 30),
  ],
  massagem: [
    s("Massagem relaxante", 60),
    s("Massagem terapêutica", 60),
    s("Pedras quentes", 75),
    s("Reflexologia", 45),
    s("Quick massage", 20),
  ],
  maquiagem: [
    s("Maquiagem social", 60),
    s("Maquiagem para noiva", 120),
    s("Maquiagem para formatura", 90),
    s("Automaquiagem (aula)", 120),
  ],
  depilacao: [
    s("Depilação perna inteira", 45),
    s("Depilação virilha", 30),
    s("Depilação axila", 15),
    s("Depilação buço", 10),
    s("Depilação a laser (sessão)", 30),
  ],
  micro: [
    s("Micropigmentação de sobrancelha", 150),
    s("Micropigmentação labial", 150),
    s("Retoque de micropigmentação", 90),
    s("Avaliação", 30),
  ],
  clinica: [
    s("Avaliação estética", 30),
    s("Toxina botulínica", 45),
    s("Preenchimento labial", 60),
    s("Bioestimulador de colágeno", 60),
    s("Skinbooster", 45),
  ],
  podologia: [
    s("Podologia completa", 60),
    s("Unha encravada", 45),
    s("Tratamento de calos", 45),
    s("Órtese ungueal", 45),
  ],
  bronze: [
    s("Bronzeamento natural", 120),
    s("Bronzeamento a jato", 30),
    s("Esfoliação corporal", 45),
  ],
  academia: [
    s("Aula experimental individual", 60),
    s("Pilates (aula individual)", 60),
    s("Personal trainer (sessão)", 60),
    s("Avaliação física", 45),
  ],
  holistico: [
    s("Reiki", 60),
    s("Acupuntura", 60),
    s("Terapia integrativa", 60),
    s("Meditação guiada", 45),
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

/** Exemplo de prêmio da fidelidade, com um serviço do ramo principal; sem ramo, um texto que serve a todos. */
export function exemploDePremio(ramos: readonly unknown[] | null | undefined): string {
  const principal = ramoPrincipal(ramos);
  return principal
    ? `10% em ${SERVICOS_SUGERIDOS[principal.id][0]!.nome}`
    : "10% no próximo atendimento";
}
