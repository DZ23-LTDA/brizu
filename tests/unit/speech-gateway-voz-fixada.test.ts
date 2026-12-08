import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * TEC-14: o modelo de voz da Sofia vem de um commit IMUTÁVEL do
 * rhasspy/piper-voices (o da tag v1.0.0). Com "main", os bytes mudaram e o
 * build limpo parava no checksum. A verificação dos bytes continua obrigatória,
 * agora por SHA-256 do PAR (modelo e configuração do mesmo commit).
 */
describe("speech-gateway: voz Piper fixada", () => {
  const dockerfile = readFileSync("services/speech-gateway/Dockerfile", "utf8");

  it("baixa a voz do commit da tag v1.0.0, nunca de main", () => {
    expect(dockerfile).not.toMatch(/piper-voices\/resolve\/main\//);
    expect(dockerfile).toMatch(
      /^ENV PIPER_VOICES_REV=375a0fe641dea077c2a47b4e9a056d6da521eed3\r?$/m,
    );
    // modelo e configuração do MESMO commit, e da voz Faber pt-BR média
    expect(dockerfile.match(/piper-voices\/resolve\/\$\{PIPER_VOICES_REV\}\//g)).toHaveLength(2);
    const voz =
      "https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/pt/pt_BR/faber/medium/pt_BR-faber-medium";
    expect(dockerfile).toContain(`-o /models/piper/pt_BR-faber-medium.onnx ${voz}.onnx \\`);
    expect(dockerfile).toContain(
      `-o /models/piper/pt_BR-faber-medium.onnx.json ${voz}.onnx.json \\`,
    );
  });

  it("confere o par por SHA-256 (valores validados contra o Hugging Face)", () => {
    expect(dockerfile).toMatch(
      /^ENV PIPER_ONNX_SHA256=858555e3a064209c57088fe6bd70c4c3dc54d03eaa00c45d5ecaf43a33f95aa7\r?$/m,
    );
    expect(dockerfile).toMatch(
      /^ENV PIPER_JSON_SHA256=7e694de195ae3fc36dd732c445eb04fb49b649854893cb5506b978f0d50a1d6f\r?$/m,
    );
    expect(dockerfile).toMatch(
      /"\$\{PIPER_ONNX_SHA256\}" \/models\/piper\/pt_BR-faber-medium\.onnx/,
    );
    expect(dockerfile).toMatch(
      /"\$\{PIPER_JSON_SHA256\}" \/models\/piper\/pt_BR-faber-medium\.onnx\.json/,
    );
    expect(dockerfile.match(/sha256sum -c -/g)).toHaveLength(1);
    // a verificação para o build: fecha o RUN dos modelos, sem "|| true" nem
    // outro "||" que a deixe passar
    const inicio = dockerfile.indexOf("RUN mkdir -p /models/whisper-base");
    const bloco = dockerfile.slice(inicio, dockerfile.indexOf("COPY app.py", inicio));
    expect(bloco).toMatch(/\| sha256sum -c -\s*$/);
    expect(bloco).not.toMatch(/\|\|/);
    // ENV, não ARG: --build-arg não troca a voz nem os hashes por fora do gate
    expect(dockerfile).not.toMatch(/^ARG PIPER_/m);
    // sem voltar ao MD5
    expect(dockerfile).not.toMatch(/md5sum/i);
  });
});
