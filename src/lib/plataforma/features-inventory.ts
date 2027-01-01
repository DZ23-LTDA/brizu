import {
  type LucideIcon,
  CalendarCheck2,
  MessageCircle,
  Wallet,
  Sparkles,
  Smartphone,
  Users,
  BarChart3,
  Gift,
  CreditCard,
  Bell,
  Zap,
  TrendingUp,
  Inbox,
  Repeat,
  Megaphone,
} from "lucide-react";

type FeatureStatus = "IMPLEMENTED" | "PARTIAL" | "BLOCKED_EXTERNAL" | "PLANNED" | "NOT_FOUND";

export interface FeatureMetadata {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  status: FeatureStatus;
  internalRoute?: string;
  category: "CORE" | "MANAGEMENT" | "GROWTH" | "EXPERIENCE";
  order: number;
}

export const REAL_FEATURES: FeatureMetadata[] = [
  // CORE
  {
    id: "agenda",
    title: "Agenda Inteligente",
    description:
      "Horários por profissional, bloqueios, encaixes e lista de espera. Os agendamentos online e os feitos pela equipe caem na mesma agenda.",
    icon: CalendarCheck2,
    status: "IMPLEMENTED",
    internalRoute: "/admin/agenda",
    category: "CORE",
    order: 1,
  },
  {
    id: "whatsapp",
    title: "WhatsApp Integrado",
    description:
      "Conecte o WhatsApp do estabelecimento pela API oficial da Meta ou por QR Code. Confirmações e lembretes saem sozinhos.",
    icon: MessageCircle,
    status: "IMPLEMENTED",
    internalRoute: "/admin/whatsapp",
    category: "CORE",
    order: 2,
  },
  {
    id: "sofia",
    // Só se promete o que está provado de ponta a ponta (G2): o chat do painel
    // depende de um gateway de IA externo que não foi provado no PC. Volta a
    // IMPLEMENTED, com o texto do que faz, quando houver essa prova.
    title: "Assistente com IA",
    description: "Assistente com IA para o painel — em breve.",
    icon: Sparkles,
    status: "PLANNED",
    category: "CORE",
    order: 3,
  },
  {
    id: "atendimento",
    title: "Central de Atendimento",
    description:
      "Uma caixa de entrada para as conversas do WhatsApp: a equipe responde e acompanha cada cliente.",
    icon: Inbox,
    status: "IMPLEMENTED",
    internalRoute: "/admin/atendimento",
    category: "CORE",
    order: 4,
  },
  {
    id: "crm",
    title: "CRM / Clientes",
    description: "Ficha de cada cliente com histórico de visitas, ticket médio e última visita.",
    icon: Users,
    status: "IMPLEMENTED",
    internalRoute: "/admin/clientes",
    category: "CORE",
    order: 5,
  },
  {
    id: "caixa",
    title: "Controle de Caixa",
    description:
      "Abertura, sangrias, suprimentos e fechamento do caixa, com o saldo esperado de cada sessão.",
    icon: Wallet,
    status: "IMPLEMENTED",
    internalRoute: "/admin/caixa",
    category: "CORE",
    order: 6,
  },

  // MANAGEMENT
  {
    id: "financeiro",
    title: "Gestão Financeira",
    description:
      "Fluxo de caixa, recebimentos, categorias e DRE simplificado (receitas menos despesas do período).",
    icon: TrendingUp,
    status: "IMPLEMENTED",
    internalRoute: "/admin/financeiro",
    category: "MANAGEMENT",
    order: 7,
  },
  {
    id: "comissoes",
    title: "Comissões",
    description:
      "Comissão calculada por serviço e por profissional, separando o que está pendente do que já foi pago.",
    icon: CreditCard,
    status: "IMPLEMENTED",
    internalRoute: "/admin/comissoes",
    category: "MANAGEMENT",
    order: 8,
  },
  {
    id: "estoque",
    title: "Produtos & Estoque",
    description:
      "Produtos e insumos com quantidade em estoque e aviso quando ficam abaixo do mínimo.",
    icon: Zap,
    status: "IMPLEMENTED",
    internalRoute: "/admin/estoque",
    category: "MANAGEMENT",
    order: 9,
  },
  {
    id: "relatorios",
    title: "Relatórios",
    description:
      "Visão geral, clientes, serviços, profissionais e resultado do período num só lugar.",
    icon: BarChart3,
    status: "IMPLEMENTED",
    internalRoute: "/admin/relatorios",
    category: "MANAGEMENT",
    order: 10,
  },

  // GROWTH
  {
    id: "fidelidade",
    title: "Fidelidade & Cashback",
    description: "Pontos e cashback configuráveis para o cliente voltar mais vezes.",
    icon: Gift,
    status: "IMPLEMENTED",
    internalRoute: "/admin/fidelidade",
    category: "GROWTH",
    order: 11,
  },
  {
    id: "assinaturas",
    title: "Clubes de Assinatura",
    description:
      "Cadastre planos com preço e serviços incluídos, inclua o cliente, marque o pagamento recebido e o benefício é descontado no atendimento.",
    icon: Repeat,
    status: "IMPLEMENTED",
    internalRoute: "/admin/clubes",
    category: "GROWTH",
    order: 12,
  },
  {
    id: "marketing",
    title: "Campanhas e Promoções",
    description:
      "Campanhas pelo WhatsApp para os clientes com telefone (você decide quando enviar), cupons de desconto e anúncios no app e no site.",
    icon: Megaphone,
    status: "IMPLEMENTED",
    internalRoute: "/admin/mensagens",
    category: "GROWTH",
    order: 13,
  },

  // EXPERIENCE
  {
    id: "booking",
    title: "Agendamento Online",
    description: "Página pública de agendamento self-service personalizada para sua marca.",
    icon: CalendarCheck2,
    status: "IMPLEMENTED",
    internalRoute: "/agendar",
    category: "EXPERIENCE",
    order: 14,
  },
  {
    id: "area-cliente",
    title: "Área do Cliente",
    description:
      "Agendamentos, histórico, pontos e pacotes no celular, num app que se instala pelo navegador.",
    icon: Smartphone,
    status: "IMPLEMENTED",
    internalRoute: "/app",
    category: "EXPERIENCE",
    order: 15,
  },
  {
    id: "notificacoes",
    title: "Notificações Multi-canal",
    description:
      "Lembretes e confirmações automáticas pelo WhatsApp e avisos no celular (push) para quem ativar as notificações.",
    icon: Bell,
    status: "IMPLEMENTED",
    internalRoute: "/admin/lembretes",
    category: "EXPERIENCE",
    order: 16,
  },
];
