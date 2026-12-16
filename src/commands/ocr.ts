import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { intro, outro, spinner, log } from "@clack/prompts";
import pc from "picocolors";
import {
  getJournalDir,
  getOpenRouterApiKey,
  getOpenRouterModel,
} from "../config";
import { resizeImage } from "../utils/image";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";

export function buildOpenRouterPayload(
  model: string,
  prompt: string,
  imageBase64: string,
  mimeType: string = "image/jpeg",
) {
  return {
    model,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: { url: `data:${mimeType};base64,${imageBase64}` },
          },
        ],
      },
    ],
  };
}

export function extractOpenRouterText(data: any): string {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  return "";
}


const PROMPT = `You are a raw OCR transcription engine.

You are NOT an assistant.
You are NOT allowed to explain anything.
You are NOT allowed to add notes.
You are NOT allowed to describe the image.
You are NOT allowed to summarize.
You are NOT allowed to infer context.
You are NOT allowed to output metadata.
You are NOT allowed to add prefixes or suffixes.
You are NOT allowed to output markdown.
You are NOT allowed to output code fences.
You are NOT allowed to output warnings.
You are NOT allowed to output comments.

Your ONLY task is to transcribe visible text exactly as written.

IMPORTANT: Each image contains TWO PAGES, scanned one after another (arranged vertically). Transcribe the pages in order: transcribe the first page fully before moving on to the second page. Do not merge or skip pages, and do not add page labels.

For line breaks: do not follow the physical line breaks of the book. Only start a new line when a paragraph ends. Transcribe continuous prose as continuous text.

STRICT OUTPUT RULES:
- Output ONLY the transcription.
- Preserve original spelling mistakes.
- Preserve original line breaks.
- Preserve punctuation exactly.
- Do not complete unfinished words.
- Do not correct grammar.
- If text is unreadable, output [unclear].
- If no readable text exists, output an empty string.

Any output that is not part of the transcription is considered a failure.

Begin transcription now.`;

export type OcrOptions = {
  dir?: string;
  force?: boolean;
  model?: string;
};

export async function ocrCommand(options: OcrOptions = {}): Promise<void> {
  intro(pc.bgMagenta(pc.black(" JRNL - OCR Transcriber ")));

  const apiKey = getOpenRouterApiKey();
  const model = getOpenRouterModel(options.model);

  const baseDir = getJournalDir(options.dir);
  const imagesSubDir = join(baseDir, "images");
  const sourceDir =
    existsSync(imagesSubDir) && statSync(imagesSubDir).isDirectory()
      ? imagesSubDir
      : baseDir;

  const validImageExts = [".png", ".jpg", ".jpeg", ".webp"];
  const imageFiles = readdirSync(sourceDir)
    .filter((f) => !f.startsWith("."))
    .filter((f) => {
      const lower = f.toLowerCase();
      return validImageExts.some((ext) => lower.endsWith(ext));
    })
    .filter((f) => statSync(join(sourceDir, f)).isFile())
    .sort();

  if (imageFiles.length === 0) {
    log.warn(`No image files found in ${pc.dim(sourceDir)}`);
    outro(pc.yellow("Nothing to transcribe."));
    return;
  }

  const outputDir = existsSync(join(baseDir, "texts"))
    ? join(baseDir, "texts")
    : baseDir;

  const workDir = join(baseDir, ".ocr_work");
  mkdirSync(workDir, { recursive: true });

  log.info(
    `Found ${pc.bold(String(imageFiles.length))} image(s) in ${pc.dim(sourceDir)}`,
  );
  log.info(`Using OpenRouter model ${pc.cyan(model)}`);

  const s = spinner();
  let processed = 0;

  let index = 0;
  for (const file of imageFiles) {
    index++;
    const stem = file.includes(".")
      ? file.slice(0, file.lastIndexOf("."))
      : file;

    const possibleTxtPaths = [
      join(outputDir, `${stem}.txt`),
      join(baseDir, "texts", `${stem}.txt`),
      join(baseDir, `${stem}.txt`),
    ];
    const existingTxtPath = possibleTxtPaths.find((p) => existsSync(p));
    const txtPath = existingTxtPath || join(outputDir, `${stem}.txt`);

    if (existingTxtPath && !options.force) {
      const existingText = readFileSync(existingTxtPath, "utf8");
      if (existingText.trim().length > 0) {
        log.step(
          pc.dim(
            `[${index}/${imageFiles.length}] Skipped ${file} (already transcribed)`,
          ),
        );
        continue;
      }
    }

    s.start(`[${index}/${imageFiles.length}] Transcribing ${pc.cyan(file)}...`);

    const resized = join(workDir, `${stem}.jpg`);
    try {
      resizeImage(join(sourceDir, file), resized);
    } catch (e) {
      s.stop(pc.red(`Resize failed for ${file}`));
      log.error(String(e));
      continue;
    }

    try {
      const imageBytes = readFileSync(resized);
      const response = await fetch(OPENROUTER_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-Title": "jrnl",
        },
        body: JSON.stringify(
          buildOpenRouterPayload(model, PROMPT, imageBytes.toString("base64")),
        ),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `OpenRouter request failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ""}`,
        );
      }

      const data = await response.json();
      const text = extractOpenRouterText(data);
      writeFileSync(txtPath, text, "utf8");
      s.stop(
        pc.green(
          `[${index}/${imageFiles.length}] Transcribed ${pc.bold(file)} (${text.length} chars)`,
        ),
      );
      processed++;
    } catch (e) {
      writeFileSync(txtPath, "", "utf8");
      s.stop(pc.red(`[${index}/${imageFiles.length}] Error on ${file}`));
      log.error(String(e));
    }
  }

  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    // cleanup
  }

  outro(pc.green(`Transcribed ${processed} new page(s).`));
}
