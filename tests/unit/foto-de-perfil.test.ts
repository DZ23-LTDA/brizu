import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LADO_DA_FOTO,
  MAX_BYTES_DA_FOTO,
  ALVO_BYTES_DA_FOTO,
  comprimirAteOAlvo,
  CAMINHO_OPACO,
  bytesDoBase64,
  caminhoDaFoto,
  novoNomeDaFoto,
  textoAlternativoDaFoto,
  validarWebpDaFoto,
  webpSoComAImagem,
} from "@/lib/conta/foto-de-perfil";

// WebP REAL de 512×512 gerado pelo canvas do Chromium (o mesmo caminho da tela).
// Ele sai com VP8X (flag de ICC) + ICCP (perfil sRGB) + VP8: o servidor recusa o
// ICCP, então o navegador limpa com webpSoComAImagem antes de enviar.
const CANVAS = new Uint8Array(readFileSync(join(__dirname, "../fixtures/foto-de-perfil-512.webp")));

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const le32 = (n: number) =>
  Uint8Array.of(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
const junta = (...partes: Uint8Array[]) => {
  const out = new Uint8Array(partes.reduce((t, p) => t + p.length, 0));
  let i = 0;
  for (const p of partes) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
const chunk = (tipo: string, dados: Uint8Array) =>
  junta(
    ascii(tipo),
    le32(dados.length),
    dados,
    dados.length % 2 ? Uint8Array.of(0) : new Uint8Array(),
  );
/** Refaz o RIFF com os chunks dados (tamanho declarado certo). */
const riff = (corpo: Uint8Array) =>
  junta(ascii("RIFF"), le32(corpo.length + 4), ascii("WEBP"), corpo);
const corpoDe = (webp: Uint8Array) => webp.slice(12);
/** O WebP do canvas já limpo (o que o navegador envia): só a imagem VP8. */
const REAL = webpSoComAImagem(CANVAS)!;
/** O mesmo, na forma estendida: VP8X sem flag nenhuma + VP8 (também válida). */
const REAL_X = riff(
  junta(chunk("VP8X", Uint8Array.of(0, 0, 0, 0, 0xff, 0x01, 0, 0xff, 0x01, 0)), corpoDe(REAL)),
);
/** O REAL_X com a flag do VP8X trocada (o VP8X é o primeiro chunk, flags no byte 20). */
const comFlag = (flag: number) => {
  const b = REAL_X.slice();
  b[20] |= flag;
  return b;
};
/** VP8L sintético (só o cabeçalho conta) de largura×altura. */
const vp8l = (w: number, h: number) => {
  const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  return riff(chunk("VP8L", junta(Uint8Array.of(0x2f), le32(bits), new Uint8Array(20))));
};
// EXIF com "localização do celular" (o que a foto não pode levar)
const EXIF = junta(ascii("Exif\0\0MM\0*"), ascii("GPSLatitude=-23.55;GPSLongitude=-46.63"));

describe("validarWebpDaFoto (servidor não confia no navegador)", () => {
  it("recusa o WebP cru do canvas (traz ICCP) e aceita o mesmo depois da limpeza", () => {
    expect(CANVAS.slice(12, 16)).toEqual(ascii("VP8X"));
    expect(validarWebpDaFoto(CANVAS)).toMatchObject({ ok: false });
    expect(REAL.slice(12, 16)).toEqual(ascii("VP8 "));
    expect(validarWebpDaFoto(REAL)).toEqual({ ok: true });
    expect(validarWebpDaFoto(REAL_X)).toEqual({ ok: true });
  });

  it("a limpeza tira todo metadado e não deixa passar duas imagens", () => {
    const sujo = riff(junta(corpoDe(CANVAS), chunk("EXIF", EXIF), chunk("XMP ", ascii("x"))));
    const limpo = webpSoComAImagem(sujo)!;
    expect(validarWebpDaFoto(limpo)).toEqual({ ok: true });
    expect(Buffer.from(limpo).includes(Buffer.from("Exif"))).toBe(false);
    expect(Buffer.from(limpo).includes(Buffer.from("GPSLatitude"))).toBe(false);
    expect(webpSoComAImagem(riff(junta(corpoDe(REAL), corpoDe(REAL))))).toBeNull();
    expect(webpSoComAImagem(Uint8Array.of(0x89, 0x50, 0x4e, 0x47))).toBeNull();
  });

  it("aceita VP8L sem perdas de 512×512", () => {
    expect(validarWebpDaFoto(vp8l(512, 512))).toEqual({ ok: true });
  });

  it("recusa o WebP real com EXIF injetado (chunk e flag do VP8X)", () => {
    const comExif = riff(junta(corpoDe(comFlag(0x08)), chunk("EXIF", EXIF)));
    expect(validarWebpDaFoto(comExif)).toMatchObject({ ok: false });
  });

  it("recusa o chunk EXIF mesmo sem a flag no VP8X", () => {
    const soChunk = riff(junta(corpoDe(REAL), chunk("EXIF", EXIF)));
    const r = validarWebpDaFoto(soChunk);
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.motivo).toMatch(/EXIF/);
  });

  it("recusa a flag de EXIF, XMP, ICC ou animação no VP8X, mesmo sem o chunk", () => {
    for (const flag of [0x08, 0x04, 0x20, 0x02])
      expect(validarWebpDaFoto(comFlag(flag)), `flag ${flag}`).toMatchObject({ ok: false });
  });

  it("recusa XMP, ICCP, ANIM e chunk desconhecido", () => {
    for (const tipo of ["XMP ", "ICCP", "ANIM", "ZZZZ"]) {
      const b = riff(junta(corpoDe(REAL), chunk(tipo, ascii("dados"))));
      expect(validarWebpDaFoto(b), tipo).toMatchObject({ ok: false });
    }
  });

  it("recusa dimensão diferente de 512×512", () => {
    for (const [w, h] of [
      [511, 512],
      [512, 511],
      [1024, 1024],
      [512, 256],
    ])
      expect(validarWebpDaFoto(vp8l(w, h)), `${w}×${h}`).toMatchObject({ ok: false });
    expect(LADO_DA_FOTO).toBe(512);
  });

  it("recusa RIFF com tamanho que não confere e bytes depois do último chunk", () => {
    const errado = REAL.slice();
    errado[4] ^= 0x01;
    expect(validarWebpDaFoto(errado)).toMatchObject({ ok: false });
    const sobra = junta(REAL, Uint8Array.of(0, 0, 0, 0));
    expect(validarWebpDaFoto(sobra)).toMatchObject({ ok: false });
  });

  it("recusa o MIME mentindo: PNG (ou JPEG) com nome/tipo de WebP", () => {
    const png = junta(
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      new Uint8Array(64),
    );
    const jpeg = junta(
      Uint8Array.of(0xff, 0xd8, 0xff, 0xe1),
      ascii("Exif\0\0"),
      new Uint8Array(64),
    );
    expect(validarWebpDaFoto(png)).toMatchObject({ ok: false });
    expect(validarWebpDaFoto(jpeg)).toMatchObject({ ok: false });
  });

  it("recusa arquivo maior que o teto e arquivo curto", () => {
    const grande = riff(junta(corpoDe(REAL), chunk("ZZZZ", new Uint8Array(MAX_BYTES_DA_FOTO))));
    expect(validarWebpDaFoto(grande)).toMatchObject({ ok: false });
    expect(validarWebpDaFoto(REAL.slice(0, 15))).toMatchObject({ ok: false });
  });

  it("recusa duas imagens no mesmo arquivo", () => {
    const dois = riff(junta(corpoDe(vp8l(512, 512)), corpoDe(vp8l(512, 512))));
    expect(validarWebpDaFoto(dois)).toMatchObject({ ok: false });
  });
});

describe("tamanho da foto gravada", () => {
  // WebP válido com exatamente `total` bytes (par)
  const deTamanho = (total: number) => {
    const dados = new Uint8Array(total - 20);
    dados.set(vp8l(512, 512).slice(20, 25));
    return riff(chunk("VP8L", dados));
  };

  it("o servidor aceita até 100 KB e recusa acima", () => {
    expect(MAX_BYTES_DA_FOTO).toBe(100 * 1024);
    expect(deTamanho(MAX_BYTES_DA_FOTO)).toHaveLength(MAX_BYTES_DA_FOTO);
    expect(validarWebpDaFoto(deTamanho(MAX_BYTES_DA_FOTO))).toEqual({ ok: true });
    expect(validarWebpDaFoto(deTamanho(MAX_BYTES_DA_FOTO + 2))).toEqual({
      ok: false,
      motivo: "arquivo maior que 100 KB",
    });
  });

  const codificador = (tamanhos: number[]) => {
    const pedidas: number[] = [];
    return {
      pedidas,
      codificar: async (q: number) => {
        pedidas.push(q);
        return new Uint8Array(tamanhos[pedidas.length - 1]!);
      },
    };
  };

  it("para na primeira qualidade que cabe em 50 KB", async () => {
    const c = codificador([ALVO_BYTES_DA_FOTO + 1, ALVO_BYTES_DA_FOTO]);
    expect(await comprimirAteOAlvo(c.codificar)).toHaveLength(ALVO_BYTES_DA_FOTO);
    expect(c.pedidas).toEqual([0.85, 0.75]);
  });

  it("sem caber em 50 KB, fica a de 0,55 se não passar de 100 KB", async () => {
    const c = codificador([90_000, 80_000, 70_000, MAX_BYTES_DA_FOTO]);
    expect(await comprimirAteOAlvo(c.codificar)).toHaveLength(MAX_BYTES_DA_FOTO);
    expect(c.pedidas).toEqual([0.85, 0.75, 0.65, 0.55]);
  });

  it("acima de 100 KB na menor qualidade não há foto", async () => {
    const c = codificador([200_000, 180_000, 150_000, MAX_BYTES_DA_FOTO + 1]);
    expect(await comprimirAteOAlvo(c.codificar)).toBeNull();
  });
});

describe("apoio", () => {
  it("base64: decodifica o válido e recusa o que não é base64", () => {
    expect(bytesDoBase64(Buffer.from(REAL).toString("base64"))).toEqual(REAL);
    expect(bytesDoBase64("não é base64!")).toBeNull();
    expect(bytesDoBase64("abc")).toBeNull();
  });

  it("nome opaco: 128 bits aleatórios, nunca repetido, e só esse formato vira URL", () => {
    const nomes = new Set(Array.from({ length: 200 }, () => novoNomeDaFoto()));
    expect(nomes.size).toBe(200);
    for (const n of nomes) expect(n).toMatch(/^[0-9a-f]{32}$/);
    const pasta = "11111111-2222-4333-8444-555555555555";
    const c = caminhoDaFoto(pasta, novoNomeDaFoto());
    expect(CAMINHO_OPACO.test(c)).toBe(true);
    for (const ruim of [
      `${pasta}/foto.webp`,
      `${pasta}/${"a".repeat(32)}.webp?v=1`,
      `../${pasta}/${"a".repeat(32)}.webp`,
      `${pasta}/${"a".repeat(32)}.png`,
      `javascript:alert(1)`,
    ])
      expect(CAMINHO_OPACO.test(ruim), ruim).toBe(false);
  });

  it("texto alternativo", () => {
    expect(textoAlternativoDaFoto("  Ana  ")).toBe("Foto de Ana");
    expect(textoAlternativoDaFoto(null)).toBe("Foto de perfil");
  });
});

/**
 * O portão de deploy compara o MD5 do comando inteiro de cada rotina. O mesmo
 * MD5 é conferido contra o job que a migração agenda em
 * tests/sql/foto-de-perfil.sql (item 12): os dois juntos pegam deriva entre a
 * migração e o portão.
 */
describe("portão de deploy da limpeza das fotos", () => {
  it("exige a rotina com o comando exato, a cada 10 min", () => {
    const portao = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(portao).toContain(
      "('brizu-limpeza-fotos-perfil', '*/10 * * * *', '6d25a5a14149d06f0378572e915b7d8e')",
    );
    const sql = readFileSync("tests/sql/foto-de-perfil.sql", "utf8");
    expect(sql).toContain("'6d25a5a14149d06f0378572e915b7d8e'");
  });
});
