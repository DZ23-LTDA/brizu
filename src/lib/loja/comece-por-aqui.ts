/**
 * As três perguntas do cadastro e a ordem do "Comece por aqui". Os códigos são as listas fechadas de
 * brizu_responder_cadastro (20261124003770): mudou aqui, muda lá.
 */

export const PERGUNTAS_DO_COMECO = [
  {
    chave: "agenda",
    pergunta: "Como você agenda hoje?",
    opcoes: [
      ["caderno", "Caderno"],
      ["whatsapp", "WhatsApp"],
      ["outro_sistema", "Outro sistema"],
      ["nao_agendo", "Ainda não agendo"],
    ],
  },
  {
    chave: "problema",
    pergunta: "Qual é o seu maior problema?",
    opcoes: [
      ["faltas", "Faltas"],
      ["mensagens", "Mensagens demais"],
      ["comissoes_caixa", "Comissões e caixa"],
      ["poucos_clientes", "Poucos clientes"],
    ],
  },
  {
    chave: "pessoas",
    pergunta: "Quantas pessoas atendem?",
    opcoes: [
      ["so_eu", "Só eu"],
      ["de_2_a_5", "De 2 a 5"],
      ["mais_de_5", "Mais de 5"],
    ],
  },
] as const;

export type ChaveDaPergunta = (typeof PERGUNTAS_DO_COMECO)[number]["chave"];
export type Respostas = Partial<Record<ChaveDaPergunta, string>>;

/** O que o painel sabe sem consulta pesada. */
export type JaFeito = {
  temClientes: boolean;
  temEquipe: boolean;
  temFoto: boolean;
  naVitrine: boolean;
};

export type Passo = {
  id: string;
  titulo: string;
  texto: string;
  para:
    | "/admin/clientes"
    | "/admin/configuracoes"
    | "/admin/configuracoes/recebimentos"
    | "/admin/lembretes"
    | "/admin/atendimento"
    | "/admin/comissoes"
    | "/admin/caixa"
    | "/admin/marketplace"
    | "/admin/galeria"
    | "/admin/profissionais";
  feito?: (f: JaFeito) => boolean;
};

const PASSOS = {
  importar: {
    id: "importar",
    titulo: "Trazer a lista de clientes",
    texto: "Importe a lista do sistema que você usa hoje.",
    para: "/admin/clientes",
    feito: (f) => f.temClientes,
  },
  link: {
    id: "link",
    titulo: "Enviar o link de agendamento",
    texto: "O cliente escolhe o horário sozinho, sem trocar mensagem.",
    para: "/admin/configuracoes",
  },
  whatsapp: {
    id: "whatsapp",
    titulo: "Ligar o WhatsApp",
    texto: "Atenda e avise pelo mesmo lugar.",
    para: "/admin/atendimento",
  },
  lembretes: {
    id: "lembretes",
    titulo: "Conferir os lembretes",
    texto: "Avisar antes do horário ajuda a evitar esquecimento.",
    para: "/admin/lembretes",
  },
  sinal: {
    id: "sinal",
    titulo: "Pedir um sinal por Pix",
    texto: "Cadastre sua chave para cobrar um sinal e proteger o horário.",
    para: "/admin/configuracoes/recebimentos",
  },
  comissoes: {
    id: "comissoes",
    titulo: "Configurar as comissões",
    texto: "Defina quanto cada pessoa recebe por serviço.",
    para: "/admin/comissoes",
  },
  caixa: {
    id: "caixa",
    titulo: "Abrir o caixa",
    texto: "Registre o que entra e o que sai no dia.",
    para: "/admin/caixa",
  },
  vitrine: {
    id: "vitrine",
    titulo: "Aparecer na busca do Brizu",
    texto: "Quem procura na sua cidade encontra você.",
    para: "/admin/marketplace",
    feito: (f) => f.naVitrine,
  },
  fotos: {
    id: "fotos",
    titulo: "Colocar fotos do seu trabalho",
    texto: "Foto ajuda quem está escolhendo onde ir.",
    para: "/admin/galeria",
    feito: (f) => f.temFoto,
  },
  equipe: {
    id: "equipe",
    titulo: "Cadastrar quem atende",
    texto: "Cada pessoa com a própria agenda.",
    para: "/admin/profissionais",
    feito: (f) => f.temEquipe,
  },
} satisfies Record<string, Passo>;

const POR_PROBLEMA: Record<string, Passo[]> = {
  faltas: [PASSOS.sinal, PASSOS.lembretes],
  // o link vem antes: não depende de ligar o WhatsApp
  mensagens: [PASSOS.link, PASSOS.whatsapp],
  comissoes_caixa: [PASSOS.comissoes, PASSOS.caixa],
  poucos_clientes: [PASSOS.vitrine, PASSOS.fotos],
};

/** Até 4 passos, na ordem das respostas, sem o que já foi feito. */
export function passosDoComeco(respostas: Respostas, feito: JaFeito): Passo[] {
  const ordem: Passo[] = [
    ...(respostas.agenda === "outro_sistema" ? [PASSOS.importar] : []),
    ...(POR_PROBLEMA[respostas.problema ?? ""] ?? []),
    ...(respostas.pessoas && respostas.pessoas !== "so_eu" ? [PASSOS.equipe] : []),
    PASSOS.link,
    PASSOS.fotos,
  ];
  return [...new Set(ordem)].filter((p: Passo) => !p.feito?.(feito)).slice(0, 4);
}
