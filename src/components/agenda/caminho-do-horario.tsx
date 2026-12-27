import { useUserContexts } from "@/hooks/use-contexts";
import { useRoles } from "@/hooks/use-role";
import { getContextualAdminRoles, podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";

const ROTA_DO_EXPEDIENTE = "/admin/configuracoes";
/** Aba das configurações onde a dona cadastra o horário de funcionamento. */
export const LINK_DO_EXPEDIENTE = `${ROTA_DO_EXPEDIENTE}?aba=horarios`;

/**
 * O caminho certo, para cada papel, quando a loja ainda não tem horário de
 * funcionamento: quem abre Configurações NESTA loja recebe o link para a aba de
 * horários; os demais (recepção, gerente, papel de outra loja), quem procurar. É a
 * mesma decisão da trava das rotas (`podeAbrirRotaAdmin` com os papéis do contexto
 * ativo), sem regra própria. Enquanto os papéis carregam, nada (sem piscar o caminho
 * errado).
 *
 * Carregado sob demanda pelo aviso da agenda (`ConfirmarConflitoGoogle`), só quando a
 * loja está sem horário: o resto da agenda não depende dos papéis da conta.
 */
export default function CaminhoDoHorario({ lojaId }: { lojaId: string }) {
  const { roles, loading: carregandoPapeis } = useRoles();
  const { active: contextoAtivo, loading: carregandoContextos } = useUserContexts();
  if (carregandoPapeis || carregandoContextos) return null;
  // só o contexto desta loja vale (o papel de outra loja não abre a desta)
  const contexto =
    contextoAtivo?.kind === "admin" && contextoAtivo.shopId === lojaId ? contextoAtivo : null;
  const abre = podeAbrirRotaAdmin(
    getContextualAdminRoles(roles as AppRoleStr[], contexto),
    ROTA_DO_EXPEDIENTE,
  );
  return abre ? (
    <a href={LINK_DO_EXPEDIENTE} className="font-medium underline underline-offset-2">
      Cadastrar o horário de funcionamento
    </a>
  ) : (
    <>Peça a quem administra o estabelecimento para cadastrar o horário.</>
  );
}
