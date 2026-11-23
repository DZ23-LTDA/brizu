-- ============================================================================
-- NO_SHOW_DOUBLE_CHARGE=0
--
-- `barber_no_show_events` não tinha unicidade por agendamento e `recordNoShow`
-- não checava evento existente: marcar a MESMA falta duas vezes criava DOIS
-- eventos cobráveis, e cada um pode virar uma cobrança no cartão do cliente.
--
-- Uma falta é um fato sobre um atendimento: acontece uma vez. O índice único
-- torna isso impossível no banco, não só no código — dois caixas clicando ao
-- mesmo tempo também não passam.
--
-- A tabela está vazia (a feature nunca funcionou: o INSERT gravava
-- charge_status='not_charged', valor recusado pela CHECK), então não há
-- duplicata pré-existente para reconciliar.
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS barber_no_show_events_um_por_agendamento
  ON public.barber_no_show_events (appointment_id);
