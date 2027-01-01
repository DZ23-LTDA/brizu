import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";

import { STRIPE_CATALOG } from "@/data/stripe-catalog";
import { formatCents } from "@/lib/reais";

// formatCents não usa Intl: este módulo entra no pacote de toda página (a home o
// usa no head), e o formatador de moeda do Intl custaria ~100 ms de CPU num celular
// lento só para montar o texto das perguntas.
const MENOR_PRECO = formatCents(STRIPE_CATALOG.starter.prices.monthly.amountCents);
const MAIOR_PRECO = formatCents(STRIPE_CATALOG.enterprise.prices.monthly.amountCents);

/**
 * Perguntas da página inicial. A seção visível e o JSON-LD FAQPage da home usam
 * este mesmo texto (o Google exige que o FAQPage repita o que está na página).
 */
export const FAQ_HOME: { q: string; a: string }[] = [
  {
    q: "Quanto custa para agendar?",
    a: "Para quem agenda, usar o Brizu é grátis. Você paga só o serviço, no local ou online quando o estabelecimento pedir sinal.",
  },
  {
    q: "O Brizu é só para salões?",
    a: "Não. É para beleza, estética e bem-estar com atendimento individual e hora marcada: cabelo, barba, unhas, cílios, estética, clínicas, tattoo, massagem e terapias integrativas.",
  },
  {
    q: "Como cadastro meu negócio?",
    a: `Crie sua conta, escolha o seu ramo (pode marcar mais de um) e teste por ${TRIAL_LABEL}, sem cartão. Se o seu negócio já aparece no Brizu, peça a reivindicação do perfil: a equipe confere a propriedade antes de liberar.`,
  },
  {
    q: "Preciso instalar algum aplicativo?",
    a: "Não. O Brizu funciona no navegador de qualquer celular, tablet ou computador, e pode ser instalado na tela inicial do celular direto pelo navegador.",
  },
  {
    // Sofia atendendo no WhatsApp só volta a ser anunciada depois do I1
    q: "Como o Brizu lembra meus clientes?",
    a: "Pelo WhatsApp que você conectar: o cliente recebe a confirmação do horário e lembretes automáticos antes do atendimento, com o link do mapa quando o endereço do seu estabelecimento está cadastrado.",
  },
];

/**
 * Perguntas frequentes públicas. Fonte ÚNICA: a página /faq (texto visível e
 * JSON-LD FAQPage) e o llms-full.txt (lido por assistentes de IA). As últimas
 * respondem às dúvidas mais buscadas do segmento ("As pessoas também perguntam").
 */
export const FAQ: { q: string; a: string }[] = [
  {
    q: "O Brizu é realmente grátis para testar?",
    a: `Sim. Você tem ${TRIAL_LABEL} de acesso total a todos os recursos, sem precisar cadastrar cartão de crédito. É tempo para testar a agenda, o sinal via Pix e os lembretes com os seus clientes.`,
  },
  {
    q: "Preciso instalar algum aplicativo no computador?",
    a: "Não. O Brizu é 100% em nuvem. Você acessa pelo navegador de qualquer dispositivo (PC, Mac, Tablet ou Celular). Para seu celular, você pode instalar o atalho na tela inicial como um PWA.",
  },
  {
    q: "Os lembretes de WhatsApp têm custo extra?",
    a: "O Brizu não cobra à parte pelas confirmações e lembretes: eles saem pelo WhatsApp que você conectar. Se usar a API oficial da Meta, a própria Meta pode cobrar pelas conversas, conforme as regras dela.",
  },
  {
    q: "Posso cancelar a assinatura quando quiser?",
    a: "Com certeza. Não acreditamos em fidelidade forçada. Você pode cancelar sua assinatura a qualquer momento diretamente pelo painel administrativo, sem multas ou burocracia.",
  },
  {
    q: "Meus dados estão seguros na plataforma?",
    a: "Em produção, a conexão é sempre criptografada (HTTPS) e os dados de cada empresa ficam isolados das outras no banco (regras de acesso por empresa). Tratamos os dados dos seus clientes seguindo a LGPD.",
  },
  {
    q: "O Brizu aceita pagamentos via PIX?",
    a: "Sim. O estabelecimento pode cobrar online por PIX ou cartão, pela Stripe; o pagamento fica registrado no próprio agendamento.",
  },
  {
    q: "Quanto custa um sistema de agendamento para salão de beleza?",
    a: `No Brizu, os planos vão de ${MENOR_PRECO} a ${MAIOR_PRECO} por mês, conforme o número de profissionais (de 1 até mais de 15), com desconto nos planos semestral e anual. Todos começam com ${TRIAL_LABEL} grátis, sem cartão. Os valores oficiais estão na página de planos.`,
  },
  {
    q: "Como agendar horário em salão de beleza pela internet?",
    a: "No Brizu, busque o serviço e a sua cidade e abra a página do estabelecimento. Nos que oferecem agendamento online, escolha o serviço, o profissional e um horário livre e confirme; a confirmação chega no WhatsApp. Nos demais, a página mostra telefone e endereço para combinar direto. Para quem agenda, é grátis.",
  },
  {
    q: "Existe aplicativo para agendar horário em barbearia?",
    a: "Sim. O Brizu funciona no navegador do celular e pode ser instalado na tela inicial, sem loja de aplicativos. Você encontra barbearias perto de você, vê os serviços e, nas que oferecem agendamento online, escolhe o horário livre e agenda em poucos toques.",
  },
  {
    q: "Como diminuir as faltas dos clientes (no-show) no salão?",
    a: "Os três recursos que mais ajudam: lembrete automático no WhatsApp antes do horário, confirmação do cliente com um toque e cobrança de sinal online (PIX ou cartão) nos horários mais disputados. O Brizu faz os três.",
  },
  {
    q: "Dá para agendar pelo WhatsApp automaticamente?",
    a: "Hoje o cliente agenda sozinho pelo link da sua página no Brizu, que você pode mandar no WhatsApp ou deixar na bio; o Brizu responde com a confirmação e os lembretes pelo WhatsApp. O atendimento automático por conversa no WhatsApp ainda não está disponível.",
  },
  {
    q: "Posso cobrar sinal ou pagamento antecipado no agendamento?",
    a: "Sim. O estabelecimento pode pedir o pagamento ou um sinal online, por PIX ou cartão, no momento do agendamento; o pagamento fica registrado no próprio agendamento.",
  },
  {
    q: "Como pagar a comissão de cada profissional automaticamente?",
    a: "O Brizu calcula a comissão de cada profissional por serviço e mostra o que está pendente e o que já foi pago. O pagamento online vai para a conta do estabelecimento; o repasse aos profissionais é feito pelo estabelecimento.",
  },
  {
    q: "Como fazer meu salão aparecer no Google?",
    a: "Mantenha o Perfil da Empresa no Google completo e ganhe avaliações. No Brizu, cada negócio também tem uma página pública própria, preparada para buscadores e assistentes de IA, com endereço, horários e serviços — e o botão de agendar quando a agenda online está ativada.",
  },
  {
    q: "O Brizu serve para academia, pilates, tatuagem e cursos?",
    a: "Tatuagem e piercing, sim: cada atendimento tem um profissional, um horário e uma duração. Pilates e personal com hora marcada funcionam do mesmo jeito. Academia de acesso livre, turmas, matrículas e cursos o Brizu não atende: ele não controla vagas por aula nem lista de alunos. Além disso, atende salões, barbearias, estética, unhas, cílios, maquiagem, depilação, micropigmentação, clínicas, podologia, massagem e terapias integrativas.",
  },
  {
    q: "Uso outro sistema. Consigo trazer meus clientes?",
    a: "Você traz a lista de clientes do Excel ou em CSV pelo painel e vê o que vai entrar antes de confirmar. Quem já está cadastrado não muda. Dá para desfazer a importação em até 30 dias: saem os clientes que ainda não foram usados nem alterados. Serviços e profissionais você cadastra no painel; o histórico de atendimentos do sistema antigo não é importado.",
  },
];
