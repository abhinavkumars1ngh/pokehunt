import { it, expect } from "vitest";
import QRCode from "qrcode";
import { PNG } from "pngjs";
import {
  BinaryBitmap,
  HybridBinarizer,
  RGBLuminanceSource,
  QRCodeReader,
} from "@zxing/library";
import { newToken } from "../src/lib/security";
import { parseEncounter } from "../src/lib/qr";
it.each(["url", "text"])(
  "generated %s PNG decodes to a valid encounter",
  async (mode) => {
    const token = newToken();
    const payload =
      mode === "url" ? `https://hunt.test/catch/${token}` : `POKEHUNT:${token}`;
    const png = PNG.sync.read(
      await QRCode.toBuffer(payload, {
        width: 800,
        margin: 4,
        errorCorrectionLevel: "H",
      }),
    );
    const pixels = new Int32Array(png.width * png.height);
    for (let i = 0; i < pixels.length; i++)
      pixels[i] =
        (png.data[i * 4] << 16) |
        (png.data[i * 4 + 1] << 8) |
        png.data[i * 4 + 2];
    const source = new RGBLuminanceSource(pixels, png.width, png.height);
    const decoded = new QRCodeReader()
      .decode(new BinaryBitmap(new HybridBinarizer(source)))
      .getText();
    expect(decoded).toBe(payload);
    expect(parseEncounter(decoded, "https://hunt.test")).toBe(token);
  },
);
