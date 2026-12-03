import { apiUrl } from "./config.js";

const barcodePattern = /^(?:\d{8}|\d{12,14})$/;

export function barcodeDigits(value) {
  const digits = value.replace(/[\s-]/g, "");
  return barcodePattern.test(digits) ? digits : null;
}

// UPC-E compresses four zeros in the UPC-A manufacturer's or item's number.
function expandUpcE(code) {
  const [numberSystem, a, b, c, d, e, last, check] = code;
  if (numberSystem !== "0" && numberSystem !== "1") return "";
  if (last <= "2") return `${numberSystem}${a}${b}${last}0000${c}${d}${e}${check}`;
  if (last === "3") return `${numberSystem}${a}${b}${c}00000${d}${e}${check}`;
  if (last === "4") return `${numberSystem}${a}${b}${c}${d}00000${e}${check}`;
  return `${numberSystem}${a}${b}${c}${d}${e}0000${last}${check}`;
}

function validCheckDigit(code) {
  const total = [...code]
    .reverse()
    .reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0);
  return total % 10 === 0;
}

export async function lookupBarcode(digits, signal) {
  const expanded = digits.length === 8 ? expandUpcE(digits) : "";
  const candidates = expanded && validCheckDigit(expanded) ? [digits, expanded] : [digits];
  for (const candidate of candidates) {
    const response = await fetch(apiUrl(`/api/products/${candidate.padStart(14, "0")}`), {
      headers: { Accept: "application/json" },
      signal,
    });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Barcode lookup failed: ${response.status}`);
    const products = (await response.json()).filter((product) => product.codeType === "UPC");
    if (products.length) return products;
  }
  return [];
}

export async function readBarcodePhoto(file) {
  const {
    BarcodeFormat,
    BinaryBitmap,
    DecodeHintType,
    HybridBinarizer,
    MultiFormatReader,
    RGBLuminanceSource,
  } = await import("@zxing/library");
  const picture = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1800 / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    const width = Math.max(1, Math.round(picture.width * scale));
    const height = Math.max(1, Math.round(picture.height * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const reader = new MultiFormatReader();
    reader.setHints(
      new Map([
        [
          DecodeHintType.POSSIBLE_FORMATS,
          [
            BarcodeFormat.UPC_A,
            BarcodeFormat.UPC_E,
            BarcodeFormat.EAN_8,
            BarcodeFormat.EAN_13,
            BarcodeFormat.ITF,
          ],
        ],
        [DecodeHintType.TRY_HARDER, true],
      ]),
    );

    for (const rotated of [false, true]) {
      canvas.width = rotated ? height : width;
      canvas.height = rotated ? width : height;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (rotated) {
        ctx.translate(height, 0);
        ctx.rotate(Math.PI / 2);
      }
      ctx.drawImage(picture, 0, 0, width, height);
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const luminance = new Uint8ClampedArray(canvas.width * canvas.height);
      for (let index = 0; index < luminance.length; index++) {
        const offset = index * 4;
        luminance[index] = (rgba[offset] + 2 * rgba[offset + 1] + rgba[offset + 2]) / 4;
      }
      const source = new RGBLuminanceSource(luminance, canvas.width, canvas.height);
      try {
        const result = reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source)));
        const code = result.getText();
        return result.getBarcodeFormat() === BarcodeFormat.UPC_E
          ? expandUpcE(code)
          : barcodeDigits(code);
      } catch {
        // A barcode held sideways can be readable after the second orientation.
      }
    }
    return null;
  } finally {
    picture.close();
  }
}
