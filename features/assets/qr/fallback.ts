// v1.128.0 (spec §9; owner decision 5; D-790): the QR decoder used where the
// browser has no built-in BarcodeDetector (Safari / iOS, Firefox).
// Package: @zxing/library 0.23.0 (Apache-2.0, zxing-js, released Apr 2026;
// one MIT dependency ts-custom-error). Pure JavaScript: no WebAssembly, so the
// Content Security Policy is unchanged. Loaded only here, by one dynamic
// import, so it is downloaded only on the scanner pages and only when needed.

export interface QrDetector {
  detect(source: HTMLVideoElement | ImageBitmap | HTMLCanvasElement): Promise<{ rawValue: string }[]>;
}

const MAX_SIDE = 640; // decode a scaled-down frame: fast enough on phones, still reads label-sized codes

export async function loadFallbackDetector(): Promise<QrDetector | null> {
  try {
    const zxing = await import("@zxing/library");
    const hints = new Map<unknown, unknown>([[zxing.DecodeHintType.POSSIBLE_FORMATS, [zxing.BarcodeFormat.QR_CODE]], [zxing.DecodeHintType.TRY_HARDER, true]]);
    const reader = new zxing.QRCodeReader();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    return {
      async detect(source) {
        const width = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
        const height = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
        if (!width || !height) return [];
        const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        // Grey levels (luminance) for zxing.
        const grey = new Uint8ClampedArray(canvas.width * canvas.height);
        for (let i = 0, p = 0; i < grey.length; i += 1, p += 4) grey[i] = ((data[p] ?? 0) * 299 + (data[p + 1] ?? 0) * 587 + (data[p + 2] ?? 0) * 114) / 1000;
        try {
          const luminance = new zxing.RGBLuminanceSource(grey, canvas.width, canvas.height);
          const result = reader.decode(new zxing.BinaryBitmap(new zxing.HybridBinarizer(luminance)), hints as Map<never, unknown>);
          return [{ rawValue: result.getText() }];
        } catch {
          return []; // no code in this frame
        } finally {
          reader.reset();
        }
      },
    };
  } catch {
    return null; // the scanner then offers manual Asset ID entry
  }
}
