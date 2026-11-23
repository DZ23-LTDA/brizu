import { AppointmentStatus } from "@/integrations/supabase/types-helpers";

/**
 * DADOS FICTÍCIOS — uso exclusivo da vitrine ("Veja por dentro" da landing).
 *
 * Nomes, telefones, valores e comissões aqui são inventados: nenhum registro
 * corresponde a cliente, profissional ou loja real. Telefones usam padrões
 * obviamente falsos ((11) 9xxxx-xxxx repetidos) justamente para não colidirem
 * com números reais.
 *
 * Regras de uso:
 *  - Nunca importar este arquivo em rota autenticada, cálculo de negócio,
 *    relatório ou qualquer caminho que grave no banco.
 *  - Quem renderiza este conteúdo precisa avisar o visitante de que é
 *    demonstração (ver o rótulo em product-preview-tabs.tsx) e passar `demo`
 *    aos componentes, para que as ações fiquem desabilitadas.
 */
export const DEMO_ONLY = true;

export const DEMO_AGENDA_DATA = {
  professionals: [
    { id: "prof-1", name: "Carlos Mendes" },
    { id: "prof-2", name: "Bruno Silva" },
    { id: "prof-3", name: "João Costa" },
  ],
  appointments: [
    {
      id: "appt-1",
      starts_at: `${new Date().toISOString().slice(0, 10)}T09:00:00`,
      ends_at: `${new Date().toISOString().slice(0, 10)}T09:45:00`,
      status: "confirmed" as AppointmentStatus,
      price: 65,
      professional_id: "prof-1",
      professional: { name: "Carlos Mendes" },
      service: { name: "Corte Premium" },
      client: { name: "João Silva", phone: "(11) 99999-9999" },
    },
    {
      id: "appt-2",
      starts_at: `${new Date().toISOString().slice(0, 10)}T10:30:00`,
      ends_at: `${new Date().toISOString().slice(0, 10)}T11:15:00`,
      status: "pending" as AppointmentStatus, // No atendimento na vdd é confirmed ou pending conforme a lógica real
      price: 45,
      professional_id: "prof-2",
      professional: { name: "Bruno Silva" },
      service: { name: "Barba Completa" },
      client: { name: "Rafael Lima", phone: "(11) 88888-8888" },
    },
    {
      id: "appt-3",
      starts_at: `${new Date().toISOString().slice(0, 10)}T11:30:00`,
      ends_at: `${new Date().toISOString().slice(0, 10)}T12:30:00`,
      status: "confirmed" as AppointmentStatus,
      price: 110,
      professional_id: "prof-1",
      professional: { name: "Carlos Mendes" },
      service: { name: "Corte + Barba" },
      client: { name: "Marcos Souza", phone: "(11) 77777-7777" },
    },
    {
      id: "appt-4",
      starts_at: `${new Date().toISOString().slice(0, 10)}T14:00:00`,
      ends_at: `${new Date().toISOString().slice(0, 10)}T14:45:00`,
      status: "pending" as AppointmentStatus,
      price: 55,
      professional_id: "prof-3",
      professional: { name: "João Costa" },
      service: { name: "Degradê" },
      client: { name: "Pedro Alves", phone: "(11) 66666-6666" },
    },
  ],
  blocks: [
    {
      id: "block-1",
      professional_id: "prof-1",
      starts_at: `${new Date().toISOString().slice(0, 10)}T12:30:00`,
      ends_at: `${new Date().toISOString().slice(0, 10)}T13:30:00`,
      title: "Almoço",
    },
  ],
};

export const DEMO_CAIXA_DATA = {
  sessions: [
    {
      id: "sess-1",
      status: "open",
      opened_at: new Date().toISOString(),
      closed_at: null,
      opening_amount_cents: 20000, // R$ 200,00
      closing_amount_cents: null,
      expected_amount_cents: 34990,
      difference_cents: 0,
      notes: "Início do dia tranquilo",
    },
  ],
  movements: {
    "sess-1": [
      {
        id: "mov-1",
        session_id: "sess-1",
        kind: "suprimento" as const,
        amount_cents: 5000,
        reason: "Troco inicial extra",
        created_at: new Date().toISOString(),
      },
      {
        id: "mov-2",
        session_id: "sess-1",
        kind: "sangria" as const,
        amount_cents: 10000,
        reason: "Pagamento fornecedor toalhas",
        created_at: new Date().toISOString(),
      },
    ],
  },
  vendas: [
    { servico: "Corte Premium", valor: 6500, hora: "09:45" },
    { servico: "Barba Completa", valor: 4500, hora: "10:30" },
    { servico: "Produto Pomada", valor: 3990, hora: "11:10" },
  ],
};

export const DEMO_COMISSOES_DATA = [
  {
    professionalId: "prof-1",
    name: "Carlos Mendes",
    pending: Array(5)
      .fill(0)
      .map((_, i) => ({
        id: `c-p-1-${i}`,
        amount: 444 / 5,
        created_at: new Date().toISOString(),
        status: "pending",
      })),
    paid: Array(10)
      .fill(0)
      .map((_, i) => ({
        id: `c-pd-1-${i}`,
        amount: 30,
        paid_at: new Date().toISOString(),
        status: "paid",
      })),
    totalPending: 444,
    totalPaid: 1200,
  },
  {
    professionalId: "prof-2",
    name: "Bruno Silva",
    pending: Array(3)
      .fill(0)
      .map((_, i) => ({
        id: `c-p-2-${i}`,
        amount: 336 / 3,
        created_at: new Date().toISOString(),
        status: "pending",
      })),
    paid: Array(8)
      .fill(0)
      .map((_, i) => ({
        id: `c-pd-2-${i}`,
        amount: 25,
        paid_at: new Date().toISOString(),
        status: "paid",
      })),
    totalPending: 336,
    totalPaid: 950,
  },
  {
    professionalId: "prof-3",
    name: "João Costa",
    pending: Array(2)
      .fill(0)
      .map((_, i) => ({
        id: `c-p-3-${i}`,
        amount: 276 / 2,
        created_at: new Date().toISOString(),
        status: "pending",
      })),
    paid: Array(5)
      .fill(0)
      .map((_, i) => ({
        id: `c-pd-3-${i}`,
        amount: 20,
        paid_at: new Date().toISOString(),
        status: "paid",
      })),
    totalPending: 276,
    totalPaid: 680,
  },
];

export const DEMO_CLIENTE_DATA = {
  nome: "João",
  proximo: {
    data: "Amanhã",
    hora: "14:00",
    servico: "Corte Premium",
    profissional: "Carlos Mendes",
  },
  fidelidade: {
    pontos: 840,
    meta: 1000,
  },
  cashback: 28.0,
  favoritos: ["Corte Premium", "Barba Completa"],
  historico: [
    { servico: "Corte Premium", data: "15/07/2026", valor: 65 },
    { servico: "Barba Completa", data: "01/07/2026", valor: 45 },
  ],
};
