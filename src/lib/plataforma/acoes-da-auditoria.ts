/**
 * Toda ação que o sistema grava em platform_audit_log, com o nome REAL da gravação. `sensivel` é o que o
 * painel de segurança destaca: quem entrou na conta de outra pessoa, tirou acesso, mudou dono, plano ou
 * função, ou calou a Sofia. tests/unit/acoes-da-auditoria.test.ts reprova ação gravada fora desta lista
 * e nome desta lista que ninguém grava (R64 V16: a lista antiga procurava "user.ban", e a gravação é "user.banned").
 */
export const ACOES_DA_AUDITORIA: Record<string, { rotulo: string; sensivel: boolean }> = {
  "user.banned": { rotulo: "Conta bloqueada", sensivel: true },
  "user.banned_sessions_left": {
    rotulo: "Conta bloqueada, mas com sessão ainda aberta",
    sensivel: true,
  },
  "user.unbanned": { rotulo: "Conta reativada", sensivel: true },
  "support.session_opened": { rotulo: "Suporte entrou na conta de uma pessoa", sensivel: true },
  "support.session_closed": { rotulo: "Acesso do suporte encerrado", sensivel: false },
  // cada linha mudada com o suporte aberto; a entrada, acima, já é o destaque
  "support.change": { rotulo: "Suporte mudou uma configuração", sensivel: false },
  "shop.billing_viewed": { rotulo: "Mensalidades consultadas pela plataforma", sensivel: false },
  "shop.support_open": { rotulo: "Ficha do estabelecimento aberta pelo suporte", sensivel: true },
  "user.password_reset": { rotulo: "E-mail de nova senha enviado", sensivel: true },
  "user.password_reset_failed": { rotulo: "E-mail de nova senha não enviado", sensivel: true },
  "user.role_granted": { rotulo: "Função concedida", sensivel: true },
  "user.role_revoked": { rotulo: "Função retirada", sensivel: true },
  "resgate.aprovado": { rotulo: "Resgate de conta aprovado", sensivel: true },
  "resgate.confirmado": { rotulo: "Resgate de conta confirmado por outra pessoa", sensivel: true },
  "resgate.confirmacao_caiu": {
    rotulo: "Resgate de conta voltou à espera longa: quem confirmou saiu",
    sensivel: true,
  },
  "resgate.recusado": { rotulo: "Resgate de conta recusado", sensivel: true },
  "resgate.cancelado": { rotulo: "Resgate de conta cancelado", sensivel: true },
  "resgate.concluido": { rotulo: "Resgate de conta concluído", sensivel: true },
  "resgate.link_reenviado": { rotulo: "Link do resgate enviado de novo", sensivel: true },
  "resgate.lista_alterada": { rotulo: "Lista de conferência do resgate alterada", sensivel: true },
  "conta.guardada_procurada": { rotulo: "Conta guardada procurada", sensivel: true },
  "conta.guardada_devolvida_pela_tela": { rotulo: "Conta guardada devolvida", sensivel: true },
  "recovery.recreate_owner": { rotulo: "Dono recuperado", sensivel: true },
  "recovery.fix_roles": { rotulo: "Funções corrigidas", sensivel: true },
  "recovery.reset_flags": { rotulo: "Opções restauradas ao padrão", sensivel: true },
  "equipe.entrou": { rotulo: "Entrou na equipe", sensivel: false },
  "equipe.saiu": { rotulo: "Saiu da equipe", sensivel: false },
  "equipe.papel_mudou": { rotulo: "Mudou de papel na equipe", sensivel: false },
  "equipe.posse_passou": { rotulo: "A posse passou para outra pessoa", sensivel: true },
  "equipe.historico_comecou": { rotulo: "O histórico da equipe começou", sensivel: false },
  "shop.change_owner": { rotulo: "Dono do estabelecimento trocado", sensivel: true },
  // só em registros antigos: a exclusão pela plataforma saiu, e o que já aconteceu continua aparecendo
  "shop.delete": { rotulo: "Exclusão de estabelecimento", sensivel: true },
  "shop.delete_failed": { rotulo: "Exclusão de estabelecimento não concluída", sensivel: true },
  "shop.suspend": { rotulo: "Estabelecimento suspenso", sensivel: true },
  "shop.reactivate": { rotulo: "Estabelecimento reativado", sensivel: true },
  "shop.change_plan": { rotulo: "Plano alterado", sensivel: true },
  "shop.revoke_override": { rotulo: "Concessão de plano revogada", sensivel: true },
  "shop.plan_refund": { rotulo: "Mensalidade devolvida pela plataforma", sensivel: true },
  "shop.plan_refund_failed": { rotulo: "Devolução de mensalidade não feita", sensivel: true },
  "sofia.pause": { rotulo: "Sofia pausada ou retomada", sensivel: true },
  "sofia.prompt_update": { rotulo: "Instruções da Sofia alteradas", sensivel: true },
  "pre_registration.invite_force_reissue": { rotulo: "Convite reemitido à força", sensivel: true },
  "account_deletion.completed": { rotulo: "Conta excluída", sensivel: true },
  "account_deletion.canceled": { rotulo: "Exclusão de conta cancelada", sensivel: false },
  "lgpd.exportacao_dados": { rotulo: "Dados exportados pelo titular", sensivel: false },
  "lgpd.exportacao_do_aparelho": {
    rotulo: "Dados exportados por um aparelho a confirmar",
    sensivel: false,
  },
  "conta.telefone_trocado": {
    rotulo: "Telefone da conta trocado pela própria pessoa",
    sensivel: false,
  },
  "conta.aparelho_confirmado": {
    rotulo: "Aparelho confirmado pela própria pessoa",
    sensivel: false,
  },
  "conta.apagou_deste_aparelho": {
    rotulo: "Apagou o que fez num aparelho a confirmar",
    sensivel: false,
  },
  "conta.saida_do_fator_pedida": {
    rotulo: "Pedido para entrar sem o aplicativo autenticador",
    sensivel: true,
  },
  "conta.saida_do_fator_concluida": {
    rotulo: "Aplicativo autenticador tirado depois da espera",
    sensivel: true,
  },
  "conta.saida_do_fator_cancelada": {
    rotulo: "Pedido para entrar sem o aplicativo cancelado",
    sensivel: true,
  },
  "ficha.aparelho_aberto": { rotulo: "Ficha aberta num aparelho novo", sensivel: true },
  "ficha.passada_para_outra_conta": { rotulo: "Ficha passada para outra conta", sensivel: true },
  "plataforma.tarifa_whatsapp": { rotulo: "Tarifa do WhatsApp cadastrada", sensivel: false },
  "lgpd.pedido.criado": { rotulo: "Pedido LGPD criado", sensivel: false },
  "lgpd.pedido.conferido": { rotulo: "Pedido LGPD conferido", sensivel: false },
  "lgpd.pedido.cancelado": { rotulo: "Pedido LGPD cancelado", sensivel: false },
  "lgpd.pedido.encerrado": { rotulo: "Pedido LGPD encerrado", sensivel: false },
  "lgpd.pedido.corrigido": { rotulo: "Pedido LGPD de correção atendido", sensivel: false },
  "lgpd.pedido.recusado": { rotulo: "Pedido LGPD recusado", sensivel: false },
  "lgpd.pedido.visto_pela_plataforma": {
    rotulo: "Pedido LGPD aberto pela plataforma",
    sensivel: true,
  },
  "lgpd.pedido.atendido_pela_plataforma": {
    rotulo: "Pedido LGPD respondido pela plataforma",
    sensivel: true,
  },
  "lgpd.pedido.corrigido_pela_plataforma": {
    rotulo: "Dado corrigido pela plataforma",
    sensivel: true,
  },
  "lgpd.pedido.contato_do_estabelecimento_visto": {
    rotulo: "Telefone do estabelecimento consultado num pedido LGPD",
    sensivel: true,
  },
  "lgpd.pedido.deixado_aberto": {
    rotulo: "Pedido de correção deixado aberto pela plataforma",
    sensivel: false,
  },
  "lgpd.pedido.anonimizado": { rotulo: "Ficha anonimizada", sensivel: true },
  "ficha.titular_confirmado": { rotulo: "Identidade da conta confirmada", sensivel: true },
  "termos.publicados": { rotulo: "Versão dos termos publicada", sensivel: true },
  "conta.numero_solto": { rotulo: "Número tirado de uma conta de cliente", sensivel: true },
  "ficha.numero_confirmado": { rotulo: "Cadastro de número parado confirmado", sensivel: true },
  "ficha.titular_confirmacao_desfeita": {
    rotulo: "Confirmação de identidade desfeita",
    sensivel: true,
  },
  "conta.guardada_por_numero_parado": {
    rotulo: "Conta guardada por número parado",
    sensivel: true,
  },
  "conta.guardada_devolvida": { rotulo: "Conta guardada devolvida", sensivel: true },
  "lgpd.descarte.falhou": { rotulo: "Descarte de dados vencidos falhou", sensivel: true },
  "lgpd.descarte.fila_parada": {
    rotulo: "Envio parado na fila há mais de 90 dias",
    sensivel: false,
  },
  "lgpd.newsletter.apagada": { rotulo: "E-mail apagado da newsletter", sensivel: false },
  "comunicado.rascunho": { rotulo: "Rascunho de comunicado salvo", sensivel: false },
  "comunicado.rascunho_apagado": { rotulo: "Rascunho de comunicado apagado", sensivel: false },
  "comunicado.publicado": { rotulo: "Comunicado publicado", sensivel: true },
  "comunicado.fim_mudado": { rotulo: "Fim do comunicado alterado", sensivel: false },
  "comunicado.encerrado": { rotulo: "Comunicado encerrado", sensivel: false },
  "shop.create_wizard": { rotulo: "Estabelecimento criado", sensivel: false },
  "shop.marketplace_publish": { rotulo: "Publicado na vitrine", sensivel: false },
  "shop.marketplace_hide": { rotulo: "Retirado da vitrine", sensivel: false },
  "whatsapp.reset_status": { rotulo: "WhatsApp conferido no provedor", sensivel: false },
  catalogo_remocao_manter: { rotulo: "Remoção do catálogo mantida", sensivel: false },
  catalogo_remocao_restaurar: { rotulo: "Item do catálogo restaurado", sensivel: false },
  "denuncia.pedir_correcao": { rotulo: "Correção pedida a um perfil denunciado", sensivel: false },
  "denuncia.encerrar_procedente": { rotulo: "Denúncia encerrada como procedente", sensivel: false },
  "denuncia.encerrar_improcedente": {
    rotulo: "Denúncia encerrada sem providência",
    sensivel: false,
  },
  "perfil.escondido": { rotulo: "Perfil escondido do site", sensivel: true },
  "perfil.mostrado": { rotulo: "Perfil de volta ao site", sensivel: true },
  "destaque.conceder": { rotulo: "Destaque patrocinado concedido", sensivel: true },
  "destaque.encerrar": { rotulo: "Destaque patrocinado encerrado", sensivel: true },
  "destaque.configurar": { rotulo: "Venda e preços do destaque alterados", sensivel: true },
  "lgpd.denuncia.apagada": { rotulo: "Contato de quem denunciou apagado", sensivel: false },
  "catalog_claim.approve": { rotulo: "Reivindicação aprovada", sensivel: true },
  "catalog_claim.reject": { rotulo: "Reivindicação recusada", sensivel: false },
};

export const ACOES_SENSIVEIS = Object.keys(ACOES_DA_AUDITORIA).filter(
  (a) => ACOES_DA_AUDITORIA[a].sensivel,
);

export const SEM_AUTOR = "Sem autor identificado";

/** Nome para a tela; ação antiga, fora da lista, aparece como foi gravada. */
export const rotuloDaAcao = (acao: string) => ACOES_DA_AUDITORIA[acao]?.rotulo ?? acao;
