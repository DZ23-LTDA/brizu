/**
 * A regra da origem do site mudou para `src/lib/config/publico.ts` (M10-A, A4).
 * Este arquivo só existe porque `src/lib/evolution.server.ts` é de frente ativa
 * (WhatsApp) e não pode ser tocado agora: a fatia A9 troca o import dele e apaga
 * este arquivo. Nenhum arquivo novo deve importar daqui.
 */
export { origemDoSite } from "@/lib/config/publico";
