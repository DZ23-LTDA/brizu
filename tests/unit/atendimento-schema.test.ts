import { describe, it, expect } from "vitest";
import { z } from "zod";
import { ConvSchema } from "@/components/admin/atendimento/types";

describe("Atendimento Types & Schema", () => {
  it("should validate a complete conversation object", () => {
    const validConv = {
      id: "conv-123",
      phone: "5511999999999",
      contact_name: "João Silva",
      client_id: "client-456",
      status: "open",
      last_message_at: new Date().toISOString(),
      last_message_preview: "Olá, gostaria de agendar",
      unread_count: 2,
      priority: "alto",
      department_id: "dept-789",
      assigned_professional_id: "pro-001",
      assigned_to: "user-001",
      ai_score: 85,
      ai_temperature: "warm",
      ai_tier: "gold",
      ai_memory_summary: "Cliente frequente, prefere cortes modernos.",
      ai_last_analyzed_at: new Date().toISOString(),
      human_requested: true,
      human_requested_at: new Date().toISOString(),
      pipeline_status: "human_active",
    };

    const result = ConvSchema.safeParse(validConv);
    expect(result.success).toBe(true);
  });

  it("should allow nullable fields", () => {
    const minimalConv = {
      id: "conv-123",
      phone: "5511999999999",
      contact_name: null,
      client_id: null,
      status: "open",
      last_message_at: new Date().toISOString(),
      last_message_preview: null,
      unread_count: 0,
      priority: "normal",
      department_id: null,
      assigned_professional_id: null,
      assigned_to: null,
      ai_score: null,
      ai_temperature: null,
      ai_tier: null,
      ai_memory_summary: null,
      ai_last_analyzed_at: null,
      human_requested: false,
      human_requested_at: null,
      pipeline_status: "bot_active",
    };

    const result = ConvSchema.safeParse(minimalConv);
    expect(result.success).toBe(true);
  });

  it("should fail on invalid enums", () => {
    const invalidConv = {
      id: "conv-123",
      phone: "5511999999999",
      contact_name: null,
      client_id: null,
      status: "open",
      last_message_at: new Date().toISOString(),
      last_message_preview: null,
      unread_count: 0,
      priority: "normal",
      department_id: null,
      assigned_professional_id: null,
      assigned_to: null,
      ai_score: null,
      ai_temperature: "VERY_HOT", // Invalid enum
      ai_tier: null,
      ai_memory_summary: null,
      ai_last_analyzed_at: null,
      human_requested: false,
      human_requested_at: null,
      pipeline_status: "bot_active",
    };

    const result = ConvSchema.safeParse(invalidConv);
    expect(result.success).toBe(false);
  });
});
