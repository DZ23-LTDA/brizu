/**
 * As telas internas da Sofia no painel (`/admin/sofia-impacto` e a conversa
 * `/admin/sofia/$threadId`) ficam fechadas até o I1 (Sofia no WhatsApp) fechar.
 *
 * Decisão do orquestrador (2026-12-17; a dona pode mudar): fora do menu e do cartão
 * de integrações; a recepção não as abre (nem por URL direta); dona, administrador e
 * gerente que as abrirem veem "Em breve". Quem tem texto de cliente na tela é a
 * conversa, por isso a recepção e o profissional ficam de fora.
 *
 * Ao fechar o I1, esta chave volta a `true` e a trava de acesso (rbac-matrix.ts) é
 * decidida de novo, com a foto da matriz (tests/fixtures/matriz-admin.json).
 */
export const TELAS_INTERNAS_DA_SOFIA_LIBERADAS = false;
