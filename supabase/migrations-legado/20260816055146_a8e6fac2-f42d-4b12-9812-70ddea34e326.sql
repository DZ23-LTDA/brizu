GRANT SELECT ON public.blog_posts TO anon;
GRANT SELECT ON public.blog_categories TO anon;
GRANT SELECT ON public.blog_posts TO authenticated;
GRANT SELECT ON public.blog_categories TO authenticated;
GRANT ALL ON public.blog_posts TO service_role;
GRANT ALL ON public.blog_categories TO service_role;

INSERT INTO public.blog_categories (id, slug, name, description) VALUES
('11111111-1111-4111-8111-111111111101', 'gestao', 'Gestão', 'Rotina, equipe e operação da barbearia'),
('11111111-1111-4111-8111-111111111102', 'marketing', 'Marketing', 'Atração, retenção e fidelização de clientes'),
('11111111-1111-4111-8111-111111111103', 'tecnologia', 'Tecnologia', 'Automação, IA e ferramentas digitais')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.blog_posts (id, title, slug, excerpt, content_md, cover_url, category_id, author_name, status, published_at, seo_title, seo_description, reading_minutes) VALUES
('22222222-2222-4222-8222-222222222201',
 'Como reduzir no-show na barbearia em até 70%',
 'como-reduzir-no-show-na-barbearia',
 'Lembretes automáticos, confirmação por WhatsApp e política de reagendamento: o passo a passo para parar de perder horários.',
 E'## O custo invisível do no-show\n\nCada horário vago é receita que não volta. Em uma agenda de 10 atendimentos por dia, 15% de faltas representam mais de 30 cortes perdidos por mês.\n\n## 1. Confirmação automática\n\nEnvie a confirmação logo após o agendamento e um lembrete 24h antes pelo WhatsApp.\n\n## 2. Facilite o reagendamento\n\nQuem consegue remarcar em dois toques raramente simplesmente some.\n\n## 3. Política clara\n\nComunique com gentileza a regra de cancelamento no momento da reserva.',
 'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111101', 'Equipe DZ23', 'published', now() - interval '2 days',
 'Como reduzir no-show na barbearia em até 70%',
 'Estratégias práticas de lembrete, confirmação e reagendamento para reduzir faltas na sua barbearia.', 6),
('22222222-2222-4222-8222-222222222202',
 'Precificação inteligente: quanto cobrar por cada serviço',
 'precificacao-inteligente-barbearia',
 'Método simples para calcular custo por hora, margem e valor percebido sem afastar o cliente.',
 E'## Comece pelo custo por hora\n\nSome custos fixos e variáveis do mês e divida pelas horas produtivas reais.\n\n## Margem e valor percebido\n\nPreço não é só custo mais margem: experiência, tempo de espera e ambiente entram na conta.\n\n## Teste e ajuste\n\nRevise a tabela a cada trimestre com dados de ocupação e ticket médio.',
 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111101', 'Equipe DZ23', 'published', now() - interval '6 days',
 'Precificação inteligente para barbearias',
 'Aprenda a calcular custo por hora, margem e valor percebido para precificar seus serviços.', 7),
('22222222-2222-4222-8222-222222222203',
 'Programa de fidelidade que realmente traz o cliente de volta',
 'programa-de-fidelidade-barbearia',
 'Pontos, recompensas e cadência de contato: como montar um programa que aumenta a frequência de visita.',
 E'## Frequência é o indicador que importa\n\nO objetivo não é desconto, é encurtar o intervalo entre visitas.\n\n## Regras simples\n\nUm ponto por atendimento, recompensa clara e prazo visível.\n\n## Comunicação no timing certo\n\nAvise quando faltar pouco para a recompensa — é o gatilho mais eficaz.',
 'https://images.unsplash.com/photo-1521590832167-7bcbfaa6381f?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111102', 'Equipe DZ23', 'published', now() - interval '10 days',
 'Programa de fidelidade para barbearias',
 'Como estruturar pontos, recompensas e comunicação para aumentar a recorrência dos clientes.', 5),
('22222222-2222-4222-8222-222222222204',
 'WhatsApp automático: o canal que vende enquanto você corta',
 'whatsapp-automatico-para-barbearias',
 'Mensagens de confirmação, lembrete, pós-atendimento e reativação — sem digitar uma linha.',
 E'## Quatro fluxos essenciais\n\n1. Confirmação de agendamento\n2. Lembrete 24h antes\n3. Agradecimento pós-atendimento\n4. Reativação de clientes inativos\n\n## Tom de voz\n\nMensagens curtas, humanas e com uma única ação clara.',
 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111103', 'Equipe DZ23', 'published', now() - interval '14 days',
 'WhatsApp automático para barbearias',
 'Os fluxos de mensagem que aumentam presença, recorrência e faturamento na sua barbearia.', 6),
('22222222-2222-4222-8222-222222222205',
 'IA na barbearia: onde ela ajuda de verdade',
 'ia-na-barbearia-onde-ajuda',
 'Atendimento 24/7, sugestão de horários e respostas instantâneas: aplicações práticas sem hype.',
 E'## Atendimento fora do horário\n\nA maior parte das mensagens chega quando a loja está fechada.\n\n## Sugestão de horários\n\nA IA cruza agenda e preferências do cliente e propõe o melhor encaixe.\n\n## Limites\n\nCasos sensíveis sempre devem cair para um humano.',
 'https://images.unsplash.com/photo-1552693673-1bf958298935?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111103', 'Equipe DZ23', 'published', now() - interval '18 days',
 'IA na barbearia: aplicações práticas',
 'Onde a inteligência artificial realmente gera resultado na operação de uma barbearia.', 5),
('22222222-2222-4222-8222-222222222206',
 'Google Meu Negócio: o guia rápido para aparecer nas buscas locais',
 'google-meu-negocio-barbearia',
 'Ficha completa, fotos reais, avaliações e link de agendamento: o básico bem feito que traz clientes novos.',
 E'## Complete tudo\n\nHorário, serviços, endereço e link de agendamento online.\n\n## Fotos reais\n\nAmbiente, equipe e resultados — nada de banco de imagens.\n\n## Avaliações\n\nPeça sempre no fim do atendimento e responda todas.',
 'https://images.unsplash.com/photo-1596728325488-58c87691e9af?q=80&w=1600&auto=format&fit=crop',
 '11111111-1111-4111-8111-111111111102', 'Equipe DZ23', 'published', now() - interval '22 days',
 'Google Meu Negócio para barbearias',
 'Guia rápido para otimizar sua ficha e aparecer nas buscas locais da sua cidade.', 4)
ON CONFLICT (slug) DO NOTHING;