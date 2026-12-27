import { describe, expect, it } from "vitest";
import { limparVideo, VideoSemLimpezaError } from "@/lib/media/limpar-video";
import { ascii, contem, juntar } from "../fixtures/fotos-com-localizacao";
import { caixa, FTYP, IMAGEM, LUGAR, n32, video } from "../fixtures/video-com-localizacao";

describe("limparVideo", () => {
  it.each(["meta", "text", "tmcd"])(
    "tira a localização de todas as caixas e da trilha %s, sem mover a imagem",
    (leitor) => {
      const original = video(leitor);
      const limpo = limparVideo(original);
      expect(contem(original, LUGAR)).toBe(true);
      for (const s of [LUGAR, "GPS", "Celular Falso", "ISO6709"])
        expect(contem(limpo, s)).toBe(false);
      expect(limpo).toHaveLength(original.length);
      const inicio = FTYP.length + 8;
      expect(limpo.subarray(inicio, inicio + IMAGEM.length)).toEqual(IMAGEM);
      expect(limparVideo(limpo)).toEqual(limpo);
      expect(contem(original, LUGAR)).toBe(true); // o original não é alterado
    },
  );

  it("mantém a trilha de som inteira", () => {
    const limpo = limparVideo(video("soun"));
    expect(contem(limpo, "GPS")).toBe(true);
    expect(contem(limpo, "ISO6709")).toBe(false);
  });

  it("zera dados que nenhuma trilha usa", () => {
    const semTelemetria = video("free");
    expect(contem(limparVideo(semTelemetria), "GPS")).toBe(false);
  });

  it.each([
    ["trilha que aponta para fora do arquivo", video("meta", 1_000_000)],
    ["trilha que aponta para o índice do filme", video("meta", FTYP.length + IMAGEM.length + 60)],
    ["posições em 32 e em 64 bits", video("meta", undefined, caixa("co64", n32(0, 0)))],
    ["dois cabeçalhos de arquivo", juntar(video(), caixa("ftyp", ascii(LUGAR)))],
    ["duas tabelas de posição na trilha", video("meta", undefined, caixa("stco", n32(0, 1, 0)))],
    ["caixas demais", juntar(video(), ...Array.from({ length: 20_000 }, () => caixa("lixo")))],
    ["arquivo cortado", video().subarray(0, 200)],
    [
      "trilha com dois conteúdos",
      juntar(FTYP, caixa("moov", caixa("trak", caixa("mdia"), caixa("mdia", ascii(LUGAR))))),
    ],
    ["sem filme", juntar(FTYP, caixa("mdat", IMAGEM))],
    ["sem imagem nem som", juntar(FTYP, caixa("moov", caixa("mvhd", n32(0))))],
    ["dados soltos no fim", juntar(video(), ascii(LUGAR))],
    ["vídeo em pedaços", juntar(video("soun"), caixa("moof"))],
    ["outro formato", ascii("RIFF0000WEBP")],
  ])("recusa: %s", (_nome, bytes) => {
    expect(() => limparVideo(bytes)).toThrow(VideoSemLimpezaError);
  });
});
