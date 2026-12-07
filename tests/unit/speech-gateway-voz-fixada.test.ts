import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * TEC-14: o modelo de voz da Sofia vem de um commit IMUTÁVEL do
 * rhasspy/piper-voices. Com "main", os bytes mudaram e o build limpo parava no
 * checksum. A verificação dos bytes continua obrigatória.
 */
describe("speech-gateway: voz Piper fixada", () => {
  const dockerfile = readFileSync("services/speech-gateway/Dockerfile", "utf8");

  it("baixa a voz de um commit de 40 caracteres, nunca de main", () => {
    expect(dockerfile).not.toMatch(/piper-voices\/resolve\/main\//);
    expect(dockerfile).toMatch(/^ARG PIPER_VOICES_REV=[0-9a-f]{40}\r?$/m);
    expect(dockerfile.match(/piper-voices\/resolve\/\$\{PIPER_VOICES_REV\}\//g)).toHaveLength(2);
  });

  it("continua conferindo os bytes do modelo e da configuração", () => {
    expect(dockerfile).toMatch(
      /e0724a2f07965f6523d2a1e96b488a4c +\/models\/piper\/pt_BR-faber-medium\.onnx"/,
    );
    expect(dockerfile).toMatch(
      /a1258e1e113c47d9a1486a9bef1daab4 +\/models\/piper\/pt_BR-faber-medium\.onnx\.json"/,
    );
    expect(dockerfile.match(/md5sum -c -/g)).toHaveLength(2);
  });
});
