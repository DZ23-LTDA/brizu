import { describe, expect, it } from "vitest";
import { recusaDoCaptcha } from "../e2e/support/captcha";

// TEC-12(3): o e2e do agendamento só clica de novo depois de uma recusa do captcha
// feita pelo servidor; qualquer outra resposta é o resultado e não se repete
describe("recusaDoCaptcha (e2e do agendamento)", () => {
  it("403 CAPTCHA_REQUIRED e 503 CAPTCHA_UNAVAILABLE: recusa do captcha, pode repetir", () => {
    expect(recusaDoCaptcha(403, { ok: false, code: "CAPTCHA_REQUIRED" })).toBe(true);
    expect(recusaDoCaptcha(503, { ok: false, code: "CAPTCHA_UNAVAILABLE" })).toBe(true);
  });

  it("a reserva feita, o conflito e outras recusas: não repete", () => {
    expect(recusaDoCaptcha(201, { id: "x" })).toBe(false);
    expect(recusaDoCaptcha(409, { code: "BOOKING_CONFLICT" })).toBe(false);
    expect(recusaDoCaptcha(429, { code: "CAPTCHA_REQUIRED" })).toBe(false);
    expect(recusaDoCaptcha(403, { code: "FORBIDDEN" })).toBe(false);
    expect(recusaDoCaptcha(503, { code: "NOT_CONFIGURED" })).toBe(false);
  });

  it("código e status cruzados ou corpo ilegível: não repete", () => {
    expect(recusaDoCaptcha(403, { code: "CAPTCHA_UNAVAILABLE" })).toBe(false);
    expect(recusaDoCaptcha(503, { code: "CAPTCHA_REQUIRED" })).toBe(false);
    expect(recusaDoCaptcha(403, null)).toBe(false);
    expect(recusaDoCaptcha(403, "CAPTCHA_REQUIRED")).toBe(false);
  });
});
