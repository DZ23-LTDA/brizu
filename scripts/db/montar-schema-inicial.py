"""Monta supabase/migrations/20261124000000_brizu_schema_inicial.sql a partir do pg_dump do public."""
import sys, re, os
S = os.path.dirname(os.path.abspath(__file__))
publico = open(os.path.join(S, 'public.sql'), encoding='utf-8').read()
# Tabelas externas de teste criadas à mão no painel da produção ("DZ23_server" e
# "sdsd", esta lendo payment_intents da Stripe via wrappers). Nenhum código usa;
# não entram no Brizu.
publico = re.sub(r'CREATE FOREIGN TABLE [\s\S]*?\n\);\n', '', publico)
publico = '\n'.join(l for l in publico.splitlines() if not re.search(r'public\.("DZ23_server"|sdsd)\b', l)) + '\n'
dados = open(os.path.join(S, 'dados_copy.sql'), encoding='utf-8').read()

def limpar(t):
    linhas = []
    for l in t.splitlines():
        if l.startswith('\\restrict') or l.startswith('\\unrestrict'):
            continue
        # regras padrão do papel interno do Supabase: são da plataforma, não do Brizu
        if l.startswith('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin'):
            continue
        if l.strip() in ('CREATE SCHEMA public;', "COMMENT ON SCHEMA public IS 'standard public schema';"):
            continue
        # Brizu e núcleo DZ23 não se misturam: o núcleo não lê o banco do Brizu direto
        # (no Supabase Cloud compartilhado ele tinha GRANTs para dz23_app/dz23_migrator).
        if l.startswith(('GRANT ', 'REVOKE ')) and re.search(r' (TO|FROM) dz23_[a-z_]+;$', l):
            continue
        linhas.append(l)
    return '\n'.join(linhas) + '\n'

cabecalho = """-- =============================================================================
-- BRIZU — SCHEMA INICIAL
--
-- Substitui as 311 migrações herdadas do dz23barber (guardadas, só para consulta,
-- em supabase/migrations-legado/). Gerado com pg_restore -s direto do arquivo de
-- backup da produção (Supabase Cloud ldenvqayxdgxkiawcgqu, 2026-11-23), que guarda
-- as permissões exatas. NÃO usar um banco restaurado como fonte: o Supabase local
-- aplica permissões padrão em cada tabela criada e infla os acessos.
--
-- Contém: estrutura completa dos schemas public, private e dz23_public_projection (tabelas, tipos, funções, gatilhos,
-- visões, políticas de RLS e permissões) + dados de referência:
--   * public.plan_entitlements (o que cada plano libera)
--   * public.blog_categories
-- NÃO contém dados de clientes, usuários, tarefas agendadas (cron) nem segredos.
--
-- Pré-requisitos do Supabase: schemas auth e storage criados pelos serviços.
-- =============================================================================

-- Durante a criação, nenhum objeto ganha acesso extra além do dono: as permissões
-- exatas da produção vêm das linhas GRANT/REVOKE do próprio dump. As regras padrão
-- da produção para objetos futuros são religadas no fim (também vindas do dump).
-- Sem isto, o Supabase de destino aplicaria as regras padrão dele e inflaria acessos.
alter default privileges for role postgres in schema public revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from public, anon, authenticated, service_role;

create extension if not exists btree_gist with schema extensions;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

"""
# storage (buckets + políticas) e tempo real, extraídos do backup da produção
sr = open(os.path.join(S, 'storage_realtime.sql'), encoding='utf-8').read()
buckets = []
dentro = False
for l in sr.splitlines():
    if l.startswith('COPY storage.buckets'):
        dentro = True; continue
    if dentro:
        if l == '\\.':
            dentro = False; continue
        c = l.split('\t')
        bid, nome, publico_b, limite, mimes = c[0], c[1], c[5], c[7], c[8]
        mimes_sql = 'null' if mimes == '\\N' else "array[" + ','.join("'" + m.strip('"') + "'" for m in mimes.strip('{}').split(',')) + "]"
        buckets.append(f"insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('{bid}', '{nome}', {'true' if publico_b == 't' else 'false'}, {limite if limite != chr(92) + 'N' else 'null'}, {mimes_sql}) on conflict (id) do nothing;")
politicas = [l for l in sr.splitlines() if l.startswith('CREATE POLICY')]
realtime = [l.replace('ADD TABLE ONLY', 'ADD TABLE') for l in sr.splitlines() if l.startswith('ALTER PUBLICATION')]
armazenamento = '\n-- ---------------- arquivos (storage): buckets privados e políticas ----------------\n' + '\n'.join(buckets) + '\n' + '\n'.join(politicas) + '\n'
# As 5 tabelas em tempo real (agenda e WhatsApp) já vêm no próprio dump do public
# (ALTER PUBLICATION ... ADD TABLE). Aqui só garantimos que a publicação existe antes.
tempo_real = """
-- ---------------- tempo real: a publicação precisa existir antes das tabelas ----------------
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
"""

destino = sys.argv[1]
esquemas = open(os.path.join(S, 'esquemas.sql'), encoding='utf-8').read()
open(destino, 'w', encoding='utf-8', newline='\n').write(cabecalho + tempo_real + '-- ---------------- schemas e acesso a eles (como na produção) ----------------\n' + limpar(esquemas) + limpar(publico) +'\n-- ---------------- dados de referência ----------------\n' + limpar(dados) + armazenamento)
print('ok', destino, sum(1 for _ in open(destino, encoding='utf-8')), 'linhas')
