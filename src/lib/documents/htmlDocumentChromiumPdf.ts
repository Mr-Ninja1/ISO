import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";

type FieldValues = Record<string, unknown>;

type BrowserGlobal = typeof globalThis & {
  __isoDocumentPdfBrowser?: Promise<Browser>;
};

function chromiumExecutablePath() {
  const configured = process.env.CHROMIUM_EXECUTABLE_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const candidates = [
    configured,
    process.platform === "win32" ? path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe") : undefined,
    process.platform === "win32" ? path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe") : undefined,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((candidate): candidate is string => Boolean(candidate));
  const found = candidates.find((candidate) => existsSync(candidate));
  return found;
}

async function launchBrowser() {
  const installedChromium = chromiumExecutablePath();
  if (installedChromium) {
    return chromium.launch({
      executablePath: installedChromium,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  }

  // Azure ZipDeploy does not install OS packages from the Dockerfile. The
  // packaged serverless binary makes PDF rendering available in that runtime.
  const serverlessChromium = (await import("@sparticuz/chromium")).default;
  return chromium.launch({
    executablePath: await serverlessChromium.executablePath(),
    headless: true,
    args: serverlessChromium.args,
  });
}

function getBrowser() {
  const shared = globalThis as BrowserGlobal;
  if (!shared.__isoDocumentPdfBrowser) {
    shared.__isoDocumentPdfBrowser = launchBrowser().catch((error: unknown) => {
      shared.__isoDocumentPdfBrowser = undefined;
      throw error;
    });
  }
  return shared.__isoDocumentPdfBrowser;
}

/** Start Chromium while the user is completing the form, not after Submit. */
export async function warmHtmlDocumentPdfRenderer() {
  await getBrowser();
}

export async function renderHtmlDocumentPdf(input: {
  html: string;
  orientation: "portrait" | "landscape";
  values: FieldValues;
  photoEvidence: string[];
}): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage({
    viewport: { width: input.orientation === "landscape" ? 1122 : 794, height: 1122 },
    deviceScaleFactor: 1,
  });
  try {
    await page.setContent(input.html, { waitUntil: "load", timeout: 15_000 });
    await page.addStyleTag({ content: `
      @page { size: A4 ${input.orientation}; margin: 8mm; }
      html, body { width: 100% !important; max-width: 100% !important; margin: 0 !important; overflow: visible !important; }
      body > * { max-width: 100% !important; }
      *, *::before, *::after { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      tr, img, [data-print-keep-together="true"] { break-inside: avoid; page-break-inside: avoid; }
      h1, h2, h3 { break-after: avoid; page-break-after: avoid; }
      input[type="file"] { visibility: hidden !important; }
    ` });
    await page.evaluate(({ values, photos }) => {
      for (const control of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-field]"))) {
        const id = control.getAttribute("data-field");
        if (!id || !Object.prototype.hasOwnProperty.call(values, id)) continue;
        const value = values[id];
        if (control instanceof HTMLInputElement && control.type === "checkbox") {
          control.checked = value === true || value === "true" || value === "on";
        } else if (control instanceof HTMLInputElement && control.type === "file") {
          if (typeof value === "string" && value.startsWith("data:image/")) {
            let image = Array.from(document.querySelectorAll<HTMLImageElement>("img[data-photo-field-preview]"))
              .find((candidate) => candidate.dataset.photoFieldPreview === id);
            if (!image) {
              image = document.createElement("img");
              image.dataset.photoFieldPreview = id;
              image.alt = "Attached photo evidence";
              image.style.cssText = "display:block;max-width:100%;max-height:140px;object-fit:contain;margin-top:2px";
              control.insertAdjacentElement("afterend", image);
            }
            image.src = value;
          }
        } else if (control instanceof HTMLTextAreaElement) control.value = value == null ? "" : String(value);
        else control.value = value == null ? "" : String(value);

        if (control instanceof HTMLInputElement && control.type !== "file" && typeof value === "string" && value.startsWith("data:image/")) {
          control.value = "";
          let image = Array.from(document.querySelectorAll<HTMLImageElement>("img[data-signature-preview]"))
            .find((candidate) => candidate.dataset.signaturePreview === id);
          if (!image) {
            image = document.createElement("img");
            image.dataset.signaturePreview = id;
            image.alt = "Saved signature";
            image.style.cssText = "display:inline-block;max-width:100%;max-height:64px;object-fit:contain;vertical-align:middle";
            control.insertAdjacentElement("afterend", image);
          }
          image.src = value;
        }
      }
      for (const control of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-field]"))) {
        const id = control.getAttribute("data-field");
        if (!id) continue;
        const value = values[id];
        if (control instanceof HTMLInputElement && control.type === "checkbox") {
          const mark = document.createElement("span");
          const checked = control.checked;
          mark.textContent = checked ? "☑" : "□";
          mark.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-width:1em;min-height:1em;font-family:Arial,sans-serif;font-size:1em;line-height:1;vertical-align:middle";
          control.replaceWith(mark);
          continue;
        }
        if (control instanceof HTMLInputElement && control.type === "file") {
          control.remove();
          continue;
        }
        if (control instanceof HTMLInputElement && typeof value === "string" && value.startsWith("data:image/")) {
          control.remove();
          continue;
        }

        const output = document.createElement("span");
        const style = getComputedStyle(control);
        output.textContent = control instanceof HTMLSelectElement
          ? (control.selectedOptions[0]?.textContent || "")
          : control.value;
        output.style.cssText = `display:block;width:${style.width};min-width:0;max-width:100%;min-height:1.2em;white-space:pre-wrap;overflow-wrap:anywhere;vertical-align:middle;text-align:${style.textAlign};font:${style.font};color:${style.color};line-height:${style.lineHeight};border:0;padding:0;margin:0;background:transparent;overflow:visible`;
        control.replaceWith(output);
      }
      if (photos.length) {
        const section = document.createElement("section");
        section.dataset.photoEvidenceExport = "true";
        section.style.cssText = "break-before:page;page-break-before:always;margin:0;padding:8mm 4mm;font-family:Arial,sans-serif;color:#172033;background:#fff";
        const heading = document.createElement("h2");
        heading.textContent = "Photo evidence";
        heading.style.cssText = "margin:0 0 6mm;font-size:18px;font-weight:700";
        section.append(heading);
        for (let index = 0; index < photos.length; index += 1) {
          const wrapper = document.createElement("div");
          wrapper.style.cssText = "break-inside:avoid;page-break-inside:avoid;margin:0 0 6mm;border:1px solid #cbd5e1;padding:3mm";
          const image = document.createElement("img");
          image.src = photos[index]!;
          image.alt = `Photo evidence ${index + 1}`;
          image.style.cssText = "display:block;width:100%;height:90mm;object-fit:contain";
          const caption = document.createElement("p");
          caption.textContent = `Photo ${index + 1}`;
          caption.style.cssText = "margin:2mm 0 0;font-size:9pt;color:#475569";
          wrapper.append(image, caption);
          section.append(wrapper);
        }
        document.body.append(section);
      }
    }, { values: input.values, photos: input.photoEvidence });
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images).map((image) => image.decode().catch(() => undefined)));
      await document.fonts.ready;
    });
    return await page.pdf({
      format: "A4",
      landscape: input.orientation === "landscape",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "8mm", right: "8mm", bottom: "8mm", left: "8mm" },
    });
  } finally {
    await page.close();
  }
}
