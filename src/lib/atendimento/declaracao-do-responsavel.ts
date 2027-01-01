/**
 * O que a tela mostra a quem agenda para outra pessoa (R61), além do campo do
 * nome: a caixa de confirmação do responsável (proposta B, escolhida pelo
 * orquestrador com a decisão delegada pela dona). Aparece só com o nome de quem
 * será atendido preenchido, começa desmarcada e é obrigatória; o servidor também
 * confere e guarda a versão do texto com o horário. Mudar o texto é trocar
 * `texto` e subir `versao` aqui e em private.brizu_declaracao_versao_aceita(), no
 * banco, nas três etapas do roteiro de deploy (item 1.73).
 */
import type { UseFormClearErrors, UseFormSetValue } from "react-hook-form";
import type { BookingClientInput } from "@/lib/comum/validation";

export type DeclaracaoDoResponsavel = {
  texto: string;
  exigeConfirmacao: boolean;
  /** Vai ao servidor com o horário; o banco recusa uma versão que não é a vigente. */
  versao: string;
};

export const DECLARACAO_DO_RESPONSAVEL: DeclaracaoDoResponsavel = {
  texto:
    "Confirmo que posso agendar para essa pessoa. Se ela for menor de idade, sou responsável por ela ou tenho a autorização de quem é.",
  exigeConfirmacao: true,
  versao: "r61-v1",
};

/**
 * O texto vigente que o servidor devolve quando a página mandou uma versão que não
 * vale mais (DECLARACAO_DESATUALIZADA); null se a resposta não trouxer um texto válido.
 */
export function textoDaDeclaracao(resposta: { declaracao?: unknown } | null | undefined) {
  const d = resposta?.declaracao as Partial<DeclaracaoDoResponsavel> | null | undefined;
  if (
    !d ||
    typeof d.texto !== "string" ||
    d.texto.trim() === "" ||
    typeof d.versao !== "string" ||
    d.versao.trim() === ""
  ) {
    return null;
  }
  return {
    texto: d.texto,
    versao: d.versao,
    exigeConfirmacao: true,
  } satisfies DeclaracaoDoResponsavel;
}

/** Orientação fixa do campo, aprovada pelo orquestrador para a fatia 2. */
export const ORIENTACAO_DO_ATENDIDO =
  "Informe só o primeiro nome ou apelido de quem será atendido.";

/**
 * "Para mim" ou "Para outra pessoa". Voltar para "Para mim" tira o erro do nome
 * de quem seria atendido e desmarca a declaração: ela não vale para uma escolha
 * nova. O nome digitado fica, para quem só trocou de ideia por engano.
 */
export function escolherParaQuem(
  form: {
    setValue: UseFormSetValue<BookingClientInput>;
    clearErrors: UseFormClearErrors<BookingClientInput>;
  },
  paraOutra: boolean,
) {
  form.setValue("paraOutraPessoa", paraOutra);
  // escolheu: o aviso "diga para quem é" (D1) já foi respondido
  form.clearErrors("paraOutraPessoa");
  if (!paraOutra) {
    form.clearErrors(["atendidoNome", "declaracaoAceita"]);
    form.setValue("declaracaoAceita", false);
  }
}
