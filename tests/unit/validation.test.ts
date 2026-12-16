import { describe, it, expect } from "vitest";
import {
  signupSchema,
  loginSchema,
  bookingClientSchema,
  professionalSchema,
  serviceSchema,
} from "@/lib/comum/validation";

describe("validation schemas (Zod)", () => {
  it("signupSchema aceita payload válido e rejeita inválidos", () => {
    expect(
      signupSchema.safeParse({
        shopName: "DZ23 Centro",
        contactName: "Ana",
        phone: "11999999999",
        email: "ana@dz.com",
        password: "secret1",
      }).success,
    ).toBe(true);

    expect(signupSchema.safeParse({ shopName: "x" }).success).toBe(false);
    expect(
      signupSchema.safeParse({
        shopName: "ok ok",
        contactName: "Ana",
        phone: "119",
        email: "ana@dz.com",
        password: "secret1",
      }).success,
    ).toBe(false);
  });

  it("loginSchema rejeita email inválido e senha curta", () => {
    expect(loginSchema.safeParse({ email: "x", password: "abcdef" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "x@y.com", password: "1" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "x@y.com", password: "abcdef" }).success).toBe(true);
  });

  it("bookingClientSchema exige email+senha quando createAccount=true", () => {
    // TEST-001: os fixtures omitiam `paymentMethod`, que é obrigatório — todo
    // agendamento tem forma de pagamento. O caso "createAccount=false deve passar"
    // falhava por esse motivo, e não pela regra em teste: a asserção sobre
    // createAccount estava mascarada por uma falha de fixture.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: false,
      }).success,
    ).toBe(true);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: true,
      }).success,
    ).toBe(false);

    // E a ausência do método de pagamento continua sendo rejeitada.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        createAccount: false,
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: true,
        email: "c@x.com",
        password: "abcdef",
      }).success,
    ).toBe(true);
  });

  it("bookingClientSchema rejeita ausência e valor inválido de paymentMethod", () => {
    // Contrato atual exige paymentMethod: ausência continua falhando.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        createAccount: false,
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "BOLETO",
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
      }).success,
    ).toBe(true);
  });

  it("professionalSchema valida commission_pct 0-100", () => {
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: 50, active: true }).success,
    ).toBe(true);
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: 150, active: true }).success,
    ).toBe(false);
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: -1, active: true }).success,
    ).toBe(false);
  });

  it("serviceSchema valida duração 5–480 min", () => {
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        duration_minutes: 30,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(true);
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        duration_minutes: 4,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(false);
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        duration_minutes: 600,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(false);
  });
});
