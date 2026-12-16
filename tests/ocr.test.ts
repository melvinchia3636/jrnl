import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

describe("OCR Skip Detection Logic", () => {
  it("detects existing transcription files across root and texts directories", () => {
    const testDir = join(process.cwd(), `.test_ocr_skip_${Date.now()}`);
    mkdirSync(join(testDir, "texts"), { recursive: true });

    try {
      const stem = "JRNL-0001";
      writeFileSync(join(testDir, "texts", `${stem}.txt`), "Existing transcribed prose", "utf8");

      const possibleTxtPaths = [
        join(testDir, "texts", `${stem}.txt`),
        join(testDir, `${stem}.txt`),
      ];
      const existingTxtPath = possibleTxtPaths.find((p) => existsSync(p));

      expect(existingTxtPath).toBe(join(testDir, "texts", "JRNL-0001.txt"));
      expect(existsSync(existingTxtPath!)).toBe(true);
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });
});

import {
  buildOpenRouterPayload,
  extractOpenRouterText,
} from "../src/commands/ocr";
import {
  DEFAULT_OPENROUTER_MODEL,
  getOpenRouterModel,
} from "../src/config";

describe("OpenRouter OCR integration", () => {
  it("builds a chat completions payload with text and image data URL", () => {
    const payload = buildOpenRouterPayload("vendor/model", "prompt", "QUJD");
    expect(payload.model).toBe("vendor/model");
    const content = payload.messages[0].content;
    expect(content[0]).toEqual({ type: "text", text: "prompt" });
    expect(content[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/jpeg;base64,QUJD" },
    });
  });

  it("extracts text from string and array content responses", () => {
    expect(
      extractOpenRouterText({ choices: [{ message: { content: "hello" } }] }),
    ).toBe("hello");
    expect(
      extractOpenRouterText({
        choices: [{ message: { content: [{ type: "text", text: "a" }, { text: "b" }] } }],
      }),
    ).toBe("ab");
    expect(extractOpenRouterText({})).toBe("");
  });

  it("resolves the OCR model from arg, env, or default", () => {
    const orig = process.env.OPENROUTER_MODEL;
    try {
      delete process.env.OPENROUTER_MODEL;
      expect(getOpenRouterModel("arg/model")).toBe("arg/model");
      expect(getOpenRouterModel()).toBe(DEFAULT_OPENROUTER_MODEL);
      process.env.OPENROUTER_MODEL = "env/model";
      expect(getOpenRouterModel()).toBe("env/model");
      expect(getOpenRouterModel("arg/model")).toBe("arg/model");
    } finally {
      if (orig === undefined) delete process.env.OPENROUTER_MODEL;
      else process.env.OPENROUTER_MODEL = orig;
    }
  });
});
