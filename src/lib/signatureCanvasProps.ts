/** Shared react-signature-canvas pen — thicker, darker strokes for forms and tables. */
export const SIGNATURE_CANVAS_PEN = {
  penColor: "#0a0a0a",
  minWidth: 1.6,
  maxWidth: 3.6,
  velocityFilterWeight: 0.45,
  dotSize: 1.9,
} as const;

export function cropSignatureCanvas(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) return canvas.toDataURL("image/png");
  const { width, height } = canvas;
  const pixels = context.getImageData(0, 0, width, height);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (pixels.data[(y * width + x) * 4 + 3]! > 8) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) return canvas.toDataURL("image/png");
  const padding = Math.max(4, Math.round(Math.min(width, height) * 0.025));
  left = Math.max(0, left - padding);
  top = Math.max(0, top - padding);
  right = Math.min(width - 1, right + padding);
  bottom = Math.min(height - 1, bottom + padding);
  const cropped = document.createElement("canvas");
  cropped.width = right - left + 1;
  cropped.height = bottom - top + 1;
  const croppedContext = cropped.getContext("2d");
  if (croppedContext) {
    const image = context.getImageData(left, top, cropped.width, cropped.height);
    for (let index = 0; index < image.data.length; index += 4) {
      const alpha = image.data[index + 3]!;
      if (alpha === 0) continue;
      image.data[index] = 0;
      image.data[index + 1] = 12;
      image.data[index + 2] = 32;
      image.data[index + 3] = Math.min(255, Math.round(alpha * 1.35));
    }
    croppedContext.putImageData(image, 0, 0);
  }
  return cropped.toDataURL("image/png");
}
