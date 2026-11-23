-- quest253 — Sofia respondia cliente por IA desde o primeiro segundo da loja
--
-- `shops.ai_auto_reply_enabled` tinha DEFAULT `true`. `create_shop_with_owner`
-- insere só (owner_id, name, slug, phone), então toda loja nova nascia com a IA
-- LIGADA: a partir do primeiro "oi" de um cliente no WhatsApp, a Sofia respondia
-- e executava ações de agenda (marcar, cancelar, remarcar) sozinha — antes de o
-- dono escrever um system prompt, revisar preço, ou sequer saber que a Sofia
-- existe. Consentimento de falar com o cliente em nome do negócio tem que ser
-- opt-IN, não opt-OUT.
--
-- Os gates de segurança que já existem (human_requested, assigned_to,
-- ai_paused_until de loja e conversa, status closed/archived, "última mensagem
-- precisa ser inbound") continuam valendo — eles pausam DEPOIS de ligada. O que
-- faltava era não vir ligada de fábrica.
--
-- Correção: DEFAULT passa a `false`. Loja nova = IA desligada até o dono ativar
-- pelo próprio toggle (sofia-barber.functions.ts).
--
-- NÃO altero linhas existentes: desligar a IA de uma loja que já a usa seria uma
-- mudança de comportamento silenciosa, e essa é decisão do dono, não da migration.
-- (No destino atual só há lojas de QA; a virada das existentes, se desejada, é
-- passo de cutover à parte.)

ALTER TABLE public.shops
  ALTER COLUMN ai_auto_reply_enabled SET DEFAULT false;
