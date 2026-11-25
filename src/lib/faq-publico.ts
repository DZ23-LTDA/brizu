import { TRIAL_LABEL } from "@/lib/billing/trial";

/**
 * Perguntas frequentes públicas. Fonte ÚNICA: a página /faq e o llms-full.txt
 * (lido por assistentes de IA) usam este mesmo texto.
 */
export const FAQ: { q: string; a: string }[] = [
  {
    q: "O Brizu é realmente grátis para testar?",
    a: `Sim. Você tem ${TRIAL_LABEL} de acesso total a todos os recursos (incluindo IA Sofia) sem precisar cadastrar cartão de crédito. É tempo suficiente para ver o no-show cair e o faturamento subir.`,
  },
  {
    q: "Preciso instalar algum aplicativo no computador?",
    a: "Não. O Brizu é 100% em nuvem. Você acessa pelo navegador de qualquer dispositivo (PC, Mac, Tablet ou Celular). Para seu celular, você pode instalar o atalho na tela inicial como um PWA.",
  },
  {
    q: "Os lembretes de WhatsApp têm custo extra?",
    a: "Não. Diferente de outros sistemas, nossa integração de WhatsApp já está inclusa nos planos, permitindo envios automáticos e ilimitados de confirmações e lembretes.",
  },
  {
    q: "Como funciona o atendimento da IA Sofia?",
    a: "A Sofia é uma IA treinada para negócios de beleza e bem-estar. Ela entende mensagens de texto e áudio no WhatsApp, consulta sua agenda em tempo real, negocia horários e confirma o agendamento sozinha.",
  },
  {
    q: "Posso cancelar a assinatura quando quiser?",
    a: "Com certeza. Não acreditamos em fidelidade forçada. Você pode cancelar sua assinatura a qualquer momento diretamente pelo painel administrativo, sem multas ou burocracia.",
  },
  {
    q: "Meus dados estão seguros na plataforma?",
    a: "Segurança é prioridade máxima. Usamos criptografia SSL de nível bancário, isolamento de dados por empresa (RLS) e backups automáticos diários. Seus dados e os dados de seus clientes estão protegidos seguindo a LGPD.",
  },
  {
    q: "O Brizu aceita pagamentos via PIX?",
    a: "Sim. Temos integração nativa para pagamentos online via PIX e Cartão de Crédito, com taxas competitivas e conciliação automática no seu caixa.",
  },
  {
    q: "Como funciona a migração de outros sistemas?",
    a: "Nossa equipe faz a migração gratuita dos seus dados de clientes e serviços. Basta nos enviar um relatório em Excel ou CSV do seu sistema antigo e nós cuidamos do resto.",
  },
];
