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

/*
 * O ouvido da Sofia (Whisper base) segue o mesmo padrão: antes vinha de
 * snapshot_download sem revisão, ou seja, da main do Systran/faster-whisper-base,
 * sem conferência de bytes. Agora cada arquivo que o faster-whisper carrega vem
 * de um commit fixo e passa pelo mesmo sha256sum do build.
 */
describe("speech-gateway: Whisper fixado", () => {
  const dockerfile = readFileSync("services/speech-gateway/Dockerfile", "utf8");
  const arquivos = [
    [
      "model.bin",
      "WHISPER_MODEL_SHA256",
      "d01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9",
    ],
    [
      "config.json",
      "WHISPER_CONFIG_SHA256",
      "56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a",
    ],
    [
      "tokenizer.json",
      "WHISPER_TOKENIZER_SHA256",
      "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab",
    ],
    [
      "vocabulary.txt",
      "WHISPER_VOCAB_SHA256",
      "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
    ],
  ] as const;

  it("baixa o Whisper de um commit fixo, sem snapshot da main", () => {
    expect(dockerfile).toMatch(
      /^ENV WHISPER_BASE_REV=ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66\r?$/m,
    );
    expect(dockerfile).not.toMatch(/snapshot_download|hf_hub_download|huggingface-cli/);
    expect(dockerfile).not.toMatch(/faster-whisper-base\/resolve\/main\//);
    const base = "https://huggingface.co/Systran/faster-whisper-base/resolve/${WHISPER_BASE_REV}";
    for (const [arquivo] of arquivos) {
      expect(dockerfile).toContain(`-o /models/whisper-base/${arquivo} ${base}/${arquivo} \\`);
    }
    // só estes quatro arquivos do Whisper são baixados
    expect(dockerfile.match(/-o \/models\/whisper-base\//g)).toHaveLength(arquivos.length);
  });

  it("confere cada arquivo do Whisper por SHA-256 no mesmo sha256sum do build", () => {
    for (const [arquivo, variavel, hash] of arquivos) {
      expect(dockerfile).toMatch(new RegExp(`^ENV ${variavel}=${hash}\\r?$`, "m"));
      expect(dockerfile).toContain(`"\${${variavel}}" /models/whisper-base/${arquivo}`);
    }
    expect(dockerfile).not.toMatch(/^ARG WHISPER_/m);
  });
});
