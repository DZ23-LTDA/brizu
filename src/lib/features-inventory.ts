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

export type FeatureStatus =
  | "IMPLEMENTED"
  | "PARTIAL"
  | "BLOCKED_EXTERNAL"
  | "PLANNED"
  | "NOT_FOUND";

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
      "Gestão completa de horários por profissional, bloqueios, serviços e fonte única de verdade multi-canal.",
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
      "Centralize o atendimento com Meta Oficial e Evolution API. Confirmações e lembretes inteligentes.",
    icon: MessageCircle,
    status: "IMPLEMENTED",
    internalRoute: "/admin/whatsapp",
    category: "CORE",
    order: 2,
  },
  {
    id: "sofia",
    title: "IA Sofia",
    description:
      "Recepcionista virtual que agenda horários, responde dúvidas e analisa o crescimento da sua barbearia.",
    icon: Sparkles,
    status: "IMPLEMENTED",
    // /admin/sofia não existe (só /admin/sofia/$threadId, sem índice). A tela
    // real da Sofia no admin é o painel de impacto.
    internalRoute: "/admin/sofia-impacto",
    category: "CORE",
    order: 3,
  },
  {
    id: "atendimento",
    title: "Central de Atendimento",
    description:
      "Inbox unificado para WhatsApp, Sofia e equipe humana no mesmo fluxo de atendimento.",
    icon: Inbox,
    status: "IMPLEMENTED",
    internalRoute: "/admin/atendimento",
    category: "CORE",
    order: 4,
  },
  {
    id: "crm",
    title: "CRM / Clientes",
    description:
      "Base de dados completa com histórico de visitas, ticket médio e perfil comportamental do cliente.",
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
      "Gestão de faturamento, sangrias, fechamento de sessões e conciliação em tempo real.",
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
    description: "DRE, fluxo de caixa e análise de lucratividade para decisões baseadas em dados.",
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
      "Cálculo automático de comissões por serviço e profissional com precisão absoluta.",
    icon: CreditCard,
    status: "IMPLEMENTED",
    internalRoute: "/admin/comissoes",
    category: "MANAGEMENT",
    order: 8,
  },
  {
    id: "estoque",
    title: "Produtos & Estoque",
    description: "Controle de insumos e vendas de produtos com alertas de estoque baixo.",
    icon: Zap,
    status: "IMPLEMENTED",
    internalRoute: "/admin/estoque",
    category: "MANAGEMENT",
    order: 9,
  },
  {
    id: "relatorios",
    title: "BI & Relatórios",
    description: "Painéis de performance, ocupação e indicadores estratégicos para sua barbearia.",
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
    description: "Sistema de pontos e recompensas configurável para aumentar a recorrência.",
    icon: Gift,
    status: "IMPLEMENTED",
    internalRoute: "/admin/fidelidade",
    category: "GROWTH",
    order: 11,
  },
  {
    id: "assinaturas",
    title: "Clubes de Assinatura",
    description: "Criação de planos recorrentes para garantir receita previsível.",
    icon: Repeat,
    status: "IMPLEMENTED",
    internalRoute: "/admin/clubes",
    category: "GROWTH",
    order: 12,
  },
  {
    id: "marketing",
    title: "Campanhas e Promoções",
    description: "Disparo de cupons e promoções segmentadas para sua base de clientes.",
    icon: Megaphone,
    status: "IMPLEMENTED",
    internalRoute: "/admin/promocoes",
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
    title: "Área do Cliente Premium",
    description: "Histórico, pontos e agendamentos acessíveis pelo celular via Web App (PWA).",
    icon: Smartphone,
    status: "IMPLEMENTED",
    internalRoute: "/app",
    category: "EXPERIENCE",
    order: 15,
  },
  {
    id: "notificacoes",
    title: "Notificações Multi-canal",
    description: "Lembretes e confirmações automáticas via WhatsApp, Push e E-mail.",
    icon: Bell,
    status: "IMPLEMENTED",
    internalRoute: "/admin/lembretes",
    category: "EXPERIENCE",
    order: 16,
  },
];
