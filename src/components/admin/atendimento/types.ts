import { z } from "zod";

export const ConvSchema = z.object({
  id: z.string(),
  phone: z.string(),
  contact_name: z.string().nullable(),
  client_id: z.string().nullable(),
  status: z.string(),
  last_message_at: z.string(),
  last_message_preview: z.string().nullable(),
  unread_count: z.number(),
  priority: z.string(),
  department_id: z.string().nullable(),
  assigned_professional_id: z.string().nullable(),
  assigned_to: z.string().nullable(),
  ai_score: z.number().nullable(),
  ai_temperature: z.enum(["cold", "warm", "hot"]).nullable(),
  ai_tier: z.enum(["bronze", "silver", "gold", "black"]).nullable(),
  ai_memory_summary: z.string().nullable(),
  ai_last_analyzed_at: z.string().nullable(),
  human_requested: z.boolean(),
  human_requested_at: z.string().nullable(),
  // R50: o aviso do sistema para a equipe (ex.: confirmação da Sofia não enviada)
  aviso_para_equipe: z.string().nullable().optional(),
  aviso_para_equipe_em: z.string().nullable().optional(),
  pipeline_status: z.enum(["bot_active", "human_active", "waiting_customer", "closed"]),
});

export type Conv = z.infer<typeof ConvSchema>;

export type Message = {
  id: string;
  direction: "inbound" | "outbound";
  body: string | null;
  status: string;
  created_at: string;
  error: string | null;
  media_type: string | null;
  sent_by: string | null;
  /** apagada para todos no WhatsApp: sem texto e sem arquivo */
  apagada_em?: string | null;
};

export type Pro = { id: string; name: string; user_id: string | null };
