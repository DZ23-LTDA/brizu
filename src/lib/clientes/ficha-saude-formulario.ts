/**
 * O formulário da ficha de saúde em forma de texto de tela e de volta: o que a pessoa digita (listas uma
 * por linha, sim/não em branco quando não respondido) vira o objeto que o banco valida.
 */
import {
  ALERTA_IDS,
  type AlertaId,
  type BlocoDaFicha,
  type CampoDaFicha,
  NOME_DO_ALERTA,
  type RespostasDaFicha,
  VERSAO_FORMULARIO,
} from "@/lib/loja/ficha-blocos";

/** Chave `bloco.campo` → o que está no controle. "" = não respondido. */
export type FormularioDeSaude = Record<string, string>;

export const chaveDoCampo = (bloco: BlocoDaFicha, campo: CampoDaFicha): string =>
  `${bloco.id}.${campo.id}`;

export function formularioDeSaude(
  blocos: readonly BlocoDaFicha[],
  respostas: RespostasDaFicha | null,
): FormularioDeSaude {
  const form: FormularioDeSaude = {};
  for (const bloco of blocos) {
    const dados = respostas?.blocos[bloco.id] ?? {};
    for (const campo of bloco.campos) {
      const valor = dados[campo.id];
      form[chaveDoCampo(bloco, campo)] = Array.isArray(valor)
        ? valor.join("\n")
        : typeof valor === "boolean"
          ? valor
            ? "sim"
            : "nao"
          : typeof valor === "string"
            ? valor
            : "";
    }
  }
  return form;
}

/** Só o que foi respondido segue; a saúde vai sempre, mesmo vazia (o banco a exige). */
export function respostasDoFormulario(
  blocos: readonly BlocoDaFicha[],
  form: FormularioDeSaude,
): RespostasDaFicha {
  const saida: RespostasDaFicha = { versao_formulario: VERSAO_FORMULARIO, blocos: {} };
  for (const bloco of blocos) {
    const dados: Record<string, unknown> = {};
    for (const campo of bloco.campos) {
      const texto = (form[chaveDoCampo(bloco, campo)] ?? "").trim();
      if (!texto) continue;
      if (campo.tipo === "sim_nao") dados[campo.id] = texto === "sim";
      else if (campo.tipo === "lista") {
        dados[campo.id] = texto
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
      } else dados[campo.id] = texto;
    }
    if (bloco.id === "saude" || Object.keys(dados).length > 0) saida.blocos[bloco.id] = dados;
  }
  return saida;
}

export const nomesDosAlertas = (alertas: readonly AlertaId[]): string =>
  ALERTA_IDS.filter((a) => alertas.includes(a))
    .map((a) => NOME_DO_ALERTA[a])
    .join(", ");
