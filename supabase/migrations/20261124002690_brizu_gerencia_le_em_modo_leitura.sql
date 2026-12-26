-- Loja em modo de leitura: a gerência volta a LER cinco cadastros que sumiam.
--
-- O defeito: appointment_reminders, equipment, service_categories,
-- service_packages e shop_news tinham uma política só, FOR ALL, com
-- "is_shop_manager(...) AND dz23_can_write(shop_id)" no USING. Em FOR ALL o
-- USING vale também para o SELECT; quando a loja cai em modo de leitura (teste
-- vencido, sem plano), dz23_can_write vira false e a dona e a gerência passam a
-- ver as listas VAZIAS (Lembretes, Equipamentos, Tipos de serviço, Promoções e
-- Pacotes vendidos), como se os dados tivessem sido apagados. Nas outras tabelas
-- com a mesma trava (barber_waiting_list, client_groups, suppliers) já havia uma
-- política de leitura à parte.
--
-- A correção: uma política de LEITURA para quem já lia (a mesma gerência:
-- is_shop_manager), sem a trava de escrita. A escrita continua presa pela
-- política FOR ALL de antes (USING e WITH CHECK com dz23_can_write): no modo de
-- leitura nada se cria, muda ou apaga. Quem não é da gerência continua sem ver
-- (a recepção não lia antes e não passa a ler). shop_news mantém as leituras
-- públicas de antes (só as notícias ativas); a nova deixa a gerência ver também
-- as inativas e as agendadas, como no modo normal.
--
-- Rollback: docs/deploy/rollback/20261124002690-desfaz-gerencia-le-em-modo-leitura.sql
-- Prova: tests/sql/gerencia-le-em-modo-leitura.sql (pela API, via authenticator).

DROP POLICY IF EXISTS "gerencia le lembretes" ON public.appointment_reminders;
CREATE POLICY "gerencia le lembretes" ON public.appointment_reminders
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

DROP POLICY IF EXISTS "gerencia le equipamentos" ON public.equipment;
CREATE POLICY "gerencia le equipamentos" ON public.equipment
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

DROP POLICY IF EXISTS "gerencia le tipos de servico" ON public.service_categories;
CREATE POLICY "gerencia le tipos de servico" ON public.service_categories
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

DROP POLICY IF EXISTS "gerencia le pacotes" ON public.service_packages;
CREATE POLICY "gerencia le pacotes" ON public.service_packages
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

DROP POLICY IF EXISTS "gerencia le promocoes" ON public.shop_news;
CREATE POLICY "gerencia le promocoes" ON public.shop_news
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));
