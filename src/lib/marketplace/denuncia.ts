import { z } from "zod";

/**
 * 1.206: "Denunciar este perfil". Regras puras (servidor e tela usam as mesmas). Os motivos e os limites
 * são os mesmos CHECK do banco (migração 20261124003466).
 */

export const MOTIVOS_DA_DENUNCIA = {
  nome_ou_foto: "Nome ou foto de outra pessoa ou empresa",
  endereco: "Endereço errado ou que não é deste estabelecimento",
  conteudo_improprio: "Conteúdo impróprio",
  golpe: "Suspeita de golpe",
} as const;

export type MotivoDaDenuncia = keyof typeof MOTIVOS_DA_DENUNCIA;

export const LIMITE_DO_TEXTO_DA_DENUNCIA = 500;
export const RETENCAO_CONTATO_DENUNCIA_DIAS = 90;
export const RETENCAO_DENUNCIA_MESES = 12;

export const esquemaDaDenuncia = z
  .object({
    slug: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[a-z0-9-]+$/),
    motivo: z.enum(["nome_ou_foto", "endereco", "conteudo_improprio", "golpe"]),
    texto: z.string().max(LIMITE_DO_TEXTO_DA_DENUNCIA).nullable(),
    contato: z.string().max(120).nullable(),
    consentimento: z.boolean(),
    captcha: z.string().max(2048).nullable(),
  })
  .strict();

export type EntradaDaDenuncia = z.input<typeof esquemaDaDenuncia>;

export type RespostaDaDenuncia =
  /** emAnalise: o perfil já recebeu muitas denúncias no dia; a tela só diz que está em análise */
  | { ok: true; emAnalise: boolean }
  | {
      ok: false;
      motivo:
        | "contato_invalido"
        | "sem_consentimento"
        | "captcha"
        | "captcha_indisponivel"
        | "limite"
        | "falha";
    };
