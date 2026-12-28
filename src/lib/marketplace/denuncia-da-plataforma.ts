/**
 * 1.206 fatia 3: o que as funções da fila de denúncias devolvem (migração 20261124003466). Quem decide o
 * acesso é o banco (super administração com o segundo fator); a tela chama direto.
 */

import type { MotivoDaDenuncia } from "@/lib/marketplace/denuncia";

export type Cursor = { em: string; id: string };
export type CursorDePerfil = { em: string; perfil: string };

export type AtoDaDenuncia = {
  ato: string;
  texto: string | null;
  feito_em: string;
  por: string | null;
};

export type Denuncia = {
  id: string;
  motivo: MotivoDaDenuncia;
  texto: string | null;
  contato: string | null;
  contato_apaga_em: string | null;
  situacao: "aberta" | "aguardando_correcao" | "encerrada";
  desfecho: "procedente" | "improcedente" | null;
  criada_em: string;
  encerrada_em: string | null;
  atos: AtoDaDenuncia[];
};

export type PaginaDeDenuncias = { denuncias: Denuncia[]; proxima: Cursor | null };

export type PerfilNaFila = PaginaDeDenuncias & {
  profile_id: string;
  total: number;
  slug: string;
  shop_id: string | null;
  estabelecimento: string | null;
  escondido: boolean;
  horarios_com_sinal: number;
};

export type FilaDeDenuncias = { perfis: PerfilNaFila[]; proxima: CursorDePerfil | null };

export type PerfilEscondido = {
  profile_id: string;
  slug: string;
  estabelecimento: string | null;
  motivo: MotivoDaDenuncia;
  o_que_corrigir: string;
  bloqueia_agendamento: boolean;
  desde: string;
  por: string | null;
  horarios_com_sinal: number;
};

export type ListaDeEscondidos = { perfis: PerfilEscondido[]; proxima: CursorDePerfil | null };

export const MINIMO_DO_TEXTO_DA_PLATAFORMA = 10;

/** Nome de outra pessoa ou golpe: esconder já para de receber agendamento novo pelo site. */
export function bloqueiaPorPadrao(motivo: MotivoDaDenuncia): boolean {
  return motivo === "nome_ou_foto" || motivo === "golpe";
}
