import { z } from "zod";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";

export const signupSchema = z.object({
  shopName: z.string().trim().min(2, "Informe o nome da empresa").max(80),
  contactName: z.string().trim().min(2, "Informe seu nome").max(80),
  phone: z.string().trim().min(10, "Telefone inválido").max(20),
  email: z.string().trim().email("E-mail inválido").max(160),
  password: z.string().min(6, "Senha deve ter ao menos 6 caracteres").max(72),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.string().trim().email("E-mail inválido"),
  password: z.string().min(6, "Senha inválida"),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const bookingClientSchema = z
  .object({
    name: z.string().trim().min(2, "Informe seu nome").max(80),
    // F23 (20261124002390): só telefone do Brasil com DDD, a mesma regra do banco
    phone: z
      .string()
      .trim()
      .max(20)
      .refine((v) => telefoneNacional(v) !== null, MENSAGEM_TELEFONE_INVALIDO),
    createAccount: z.boolean().optional(),
    email: z.string().trim().email("E-mail inválido").max(160).optional().or(z.literal("")),
    password: z.string().min(6, "Mínimo 6 caracteres").max(72).optional().or(z.literal("")),
    paymentMethod: z.enum(["CARD", "PIX", "LOCAL"]),
  })
  .refine((v) => !v.createAccount || (!!v.email && !!v.password && v.password.length >= 6), {
    message: "Preencha e-mail e senha (6+ chars)",
    path: ["password"],
  });
export type BookingClientInput = z.infer<typeof bookingClientSchema>;

export const professionalSchema = z.object({
  name: z.string().trim().min(2).max(80),
  specialty: z.string().trim().max(80).optional().or(z.literal("")),
  photo_url: z.string().trim().optional().or(z.literal("")),
  commission_pct: z.number().min(0).max(100),
  active: z.boolean(),
  /**
   * Acesso ao sistema é OPCIONAL: um profissional pode existir sem login DZ23.
   * Vazio = "profissional sem acesso ao sistema". Nenhum usuário ou membership
   * é criado automaticamente a partir deste formulário.
   */
  user_id: z.string().uuid("Informe um ID de usuário válido").optional().or(z.literal("")),
});
export type ProfessionalInput = z.infer<typeof professionalSchema>;

export const serviceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  category: z.string().trim().max(60).optional().or(z.literal("")),
  price: z.number().min(0),
  duration_minutes: z.number().int().min(5).max(480),
  commission_pct: z.number().min(0).max(100).optional(),
  active: z.boolean(),
  public_visible: z.boolean(),
});
export type ServiceInput = z.infer<typeof serviceSchema>;
