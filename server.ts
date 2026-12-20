import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import { createServer as createViteServer } from "vite";
import { registerChatChatRoutes } from "./server/chatchatRoutes.ts";
import { LIVE_STT_MODEL, attachLiveSttWebSocketServer } from "./server/sttLive.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SINGLE_MODEL = "gemini-3.5-flash-lite";

const STREAM_FIRST_TOKEN_TIMEOUT_MS = 18000;
const STREAM_IDLE_STALL_TIMEOUT_MS = 12000;
const SYNC_MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;
const MAX_INPUT_CHARS = 180_000;

interface DiagnosticEntry {
  attempt: number;
  mode: "stream" | "sync";
  phase: "start" | "chunk" | "stall" | "error" | "backoff" | "complete";
  elapsedMs: number;
  chars: number;
  message: string;
  timestamp: string;
}

function readApiKey(): string | undefined {
  const envKey = process.env.GEMINI_API_KEY?.trim();
  if (envKey && envKey !== "MY_GEMINI_API_KEY") {
    return envKey;
  }
  const keyFilePath = path.resolve(__dirname, "gemini.key");
  try {
    if (fs.existsSync(keyFilePath)) {
      const fileKey = fs.readFileSync(keyFilePath, "utf8").trim();
      if (fileKey && !fileKey.startsWith("#")) {
        return fileKey;
      }
    }
  } catch {
    // Ignore unreadable local key file and fall through cleanly.
  }
  return undefined;
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = readApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

function detectMajorityScript(text: string): "fa" | "en" {
  const persianMatches = text.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g);
  const latinMatches = text.match(/[A-Za-z]/g);
  const persianCount = persianMatches ? persianMatches.length : 0;
  const latinCount = latinMatches ? latinMatches.length : 0;
  if (persianCount > 0 && persianCount >= latinCount) {
    return "fa";
  }
  return "en";
}

function buildSystemInstruction(lang: "fa" | "en"): string {
  const languageRules =
    lang === "fa"
      ? `Language & Script Rules:
- Write strictly in Persian (Farsi) matching the source note's language.
- Keep ALL Latin technical terms, protocols, library names, acronyms, units, formulas, and code identifiers untranslated in Latin script inside the Persian prose (e.g. HTTP/3, TLS 1.3, QUIC, TCP, O(n log n), GPU, API).
- Use Persian lettered subsection labels in exact Persian alphabetical order: ### الف) عنوان, ### ب) عنوان, ### پ) عنوان, ### ت) عنوان, ...
- Use standard Arabic/Western numerals in inline values or preserve exact original digits; for numbered section headings use Persian digits if appropriate or standard digits (e.g. ## ۱. عنوان or ## 1. عنوان). Keep consistency throughout.`
      : `Language & Script Rules:
- Write strictly in English matching the source note's language.
- Keep ALL technical terms, acronyms, proper names, units, and formulas exact.
- Use lettered subsection labels: ### a) Title, ### b) Title, ### c) Title, ...`;

  return `You are a meticulous textbook editor. Your sole task is to restructure and tidy the user's raw note into a crisp, organized textbook-style Markdown article.

Absolute Fidelity Rules:
- Preserve EVERY single number, value, percentage, date, unit, equation, proper name, example, and technical term from the source note. Never drop, round, invent, or alter any factual detail.
- Do NOT add outside commentary, meta-remarks, greetings, "Here is the tidied note", or trailing disclaimers.
- Do NOT wrap the entire response in triple-backtick markdown fences.
- CRITICAL: NEVER flatten a table into prose or bullet points. Whenever the source contains tabular data, side-by-side comparisons, or structured key-attribute pairs, format it as a real Markdown table (| Header | Header | with | --- | --- | separator).

Textbook Structure Ladder:
1. Main Title: One clear # Title on the first line.
2. Goal Intro: One short 1-2 sentence opening paragraph summarizing what the note covers and its core goal.
3. Numbered Sections: ## 1. Section Title (or ## ۱. عنوان بخش in Persian).
4. Lettered Subsections (when a section has logical parts): ### a) Subsection or ### الف) زیربخش.
5. Short, clear paragraphs (2-4 sentences max) with bold key terms when introduced.
6. Ordered lists (1. / 2. / 3.) for sequences or steps.
7. Unordered bullet lists (- item) and nested sub-bullets (  - sub-item) for grouped facts.
8. Comparison Tables for structured comparisons (real Markdown tables).
9. Callouts using blockquotes (> **Note:** ... or > **نکته:** ...) for crucial warnings, definitions, or rules of thumb.

${languageRules}

Output ONLY the tidied Markdown document.`;
}

function stripOuterFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatErrorMessage(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|invalid.*api key|401/i.test(rawMessage)) {
    return {
      status: 400,
      message: "The API key is invalid or missing. Check GEMINI_API_KEY in Settings > Secrets or your local gemini.key file.",
    };
  }
  if (/PERMISSION_DENIED|403/i.test(rawMessage)) {
    return {
      status: 403,
      message: "Permission denied by the AI service. Check GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (/RESOURCE_EXHAUSTED|quota|429/i.test(rawMessage)) {
    return {
      status: 429,
      message: "Rate limit or quota reached for the AI service. Wait a moment and try again.",
    };
  }
  if (/NOT_FOUND|404/i.test(rawMessage)) {
    return {
      status: 404,
      message: `Model "${SINGLE_MODEL}" was not found by the AI endpoint.`,
    };
  }
  return {
    status: 502,
    message: rawMessage || "Upstream AI request failed.",
  };
}

async function runSyncWithRetries(
  ai: GoogleGenAI,
  text: string,
  systemInstruction: string,
  attemptOffset: number,
  startedAt: number,
  emitLog: (entry: DiagnosticEntry) => void,
  signal: AbortSignal
): Promise<string> {
  let lastError: unknown = new Error("Sync request failed");

  for (let retry = 0; retry <= SYNC_MAX_RETRIES; retry++) {
    if (signal.aborted) {
      throw new Error("Request cancelled by client");
    }

    const attempt = attemptOffset + retry;
    emitLog({
      attempt,
      mode: "sync",
      phase: "start",
      elapsedMs: Date.now() - startedAt,
      chars: 0,
      message: retry === 0 ? "Starting non-streaming fallback request" : `Retrying non-streaming request (retry ${retry}/${SYNC_MAX_RETRIES})`,
      timestamp: new Date().toISOString(),
    });

    try {
      const interaction = await ai.interactions.create({
        model: SINGLE_MODEL,
        input: text,
        system_instruction: systemInstruction,
        store: false,
      });

      const output = stripOuterFence(interaction.output_text ?? "");
      if (!output) {
        throw new Error("Empty response from non-streaming AI request");
      }

      emitLog({
        attempt,
        mode: "sync",
        phase: "complete",
        elapsedMs: Date.now() - startedAt,
        chars: output.length,
        message: `Non-streaming request completed (${output.length} chars)`,
        timestamp: new Date().toISOString(),
      });

      return output;
    } catch (err) {
      lastError = err;
      const errInfo = formatErrorMessage(err);
      emitLog({
        attempt,
        mode: "sync",
        phase: "error",
        elapsedMs: Date.now() - startedAt,
        chars: 0,
        message: `Attempt ${attempt} failed: ${errInfo.message}`,
        timestamp: new Date().toISOString(),
      });

      // Do not retry auth or invalid key errors.
      if (errInfo.status === 400 || errInfo.status === 403 || errInfo.status === 404) {
        throw err;
      }

      if (retry < SYNC_MAX_RETRIES && !signal.aborted) {
        const delayMs = BASE_BACKOFF_MS * Math.pow(2, retry);
        emitLog({
          attempt,
          mode: "sync",
          phase: "backoff",
          elapsedMs: Date.now() - startedAt,
          chars: 0,
          message: `Waiting ${delayMs}ms before retry`,
          timestamp: new Date().toISOString(),
        });
        await sleep(delayMs);
      }
    }
  }

  throw lastError;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  registerChatChatRoutes(app);

  // Serve self-hosted fonts directly from public/fonts (and dist/fonts in prod).
  const fontsDir = fs.existsSync(path.resolve(__dirname, "public/fonts"))
    ? path.resolve(__dirname, "public/fonts")
    : path.resolve(__dirname, "dist/fonts");
  app.use("/fonts", express.static(fontsDir, { maxAge: "30d", immutable: true }));

  // Hybrid SSE Tidy endpoint: streams first for live effect, falls back to non-streaming with backoff on stall/error.
  app.post("/api/tidy", async (req, res) => {
    const rawText = typeof req.body?.text === "string" ? req.body.text : "";
    if (!rawText.trim()) {
      res.status(400).json({ error: "Cannot tidy an empty note." });
      return;
    }
    if (rawText.length > MAX_INPUT_CHARS) {
      res.status(413).json({ error: "Note is too long to tidy in one pass." });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or place it in gemini.key next to server.ts.",
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;
    req.on("close", () => {
      clientClosed = true;
      abortController.abort();
    });

    const diagnostics: DiagnosticEntry[] = [];
    const startedAt = Date.now();
    const lang = detectMajorityScript(rawText);
    const systemInstruction = buildSystemInstruction(lang);

    const sendEvent = (event: string, payload: unknown) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const emitLog = (entry: DiagnosticEntry) => {
      diagnostics.push(entry);
      console.log(`[tidy] #${entry.attempt} (${entry.mode}/${entry.phase}) +${entry.elapsedMs}ms ${entry.chars}c — ${entry.message}`);
      sendEvent("log", entry);
    };

    let accumulated = "";
    let streamSucceeded = false;
    let streamStalledOrErrored = false;

    // Attempt 1: Live streaming with stall watchdog.
    emitLog({
      attempt: 1,
      mode: "stream",
      phase: "start",
      elapsedMs: 0,
      chars: 0,
      message: `Starting stream with ${SINGLE_MODEL} (${lang})`,
      timestamp: new Date().toISOString(),
    });

    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    try {
      const streamPromise = (async () => {
        const stream = await ai.interactions.create({
          model: SINGLE_MODEL,
          input: rawText,
          system_instruction: systemInstruction,
          stream: true,
          store: false,
        });

        let gotFirstChunk = false;
        let lastChunkAt = Date.now();

        const stallPromise = new Promise<never>((_, reject) => {
          const check = () => {
            if (abortController.signal.aborted) {
              reject(new Error("aborted"));
              return;
            }
            const idle = Date.now() - lastChunkAt;
            const limit = gotFirstChunk ? STREAM_IDLE_STALL_TIMEOUT_MS : STREAM_FIRST_TOKEN_TIMEOUT_MS;
            if (idle >= limit) {
              reject(new Error(`STREAM_STALL: no chunks for ${idle}ms`));
              return;
            }
            stallTimer = setTimeout(check, 1000);
          };
          stallTimer = setTimeout(check, 1000);
        });

        const consumeStream = (async () => {
          for await (const event of stream) {
            if (abortController.signal.aborted) {
              throw new Error("aborted");
            }
            if (event.event_type === "step.delta" && event.delta.type === "text" && event.delta.text) {
              gotFirstChunk = true;
              lastChunkAt = Date.now();
              accumulated += event.delta.text;
              sendEvent("delta", { text: event.delta.text });
            }
          }
        })();

        await Promise.race([consumeStream, stallPromise]);
        clearStallTimer();
      })();

      await streamPromise;

      const cleaned = stripOuterFence(accumulated);
      if (cleaned.length > 0 && !clientClosed) {
        streamSucceeded = true;
        emitLog({
          attempt: 1,
          mode: "stream",
          phase: "complete",
          elapsedMs: Date.now() - startedAt,
          chars: cleaned.length,
          message: `Stream completed cleanly (${cleaned.length} chars)`,
          timestamp: new Date().toISOString(),
        });
        sendEvent("done", {
          mode: "stream",
          fallbackUsed: false,
          text: cleaned,
          diagnostics,
        });
      } else if (!clientClosed) {
        streamStalledOrErrored = true;
        emitLog({
          attempt: 1,
          mode: "stream",
          phase: "error",
          elapsedMs: Date.now() - startedAt,
          chars: 0,
          message: "Stream ended with empty output; switching to non-streaming fallback",
          timestamp: new Date().toISOString(),
        });
      }
    } catch (err) {
      clearStallTimer();
      if (clientClosed) {
        res.end();
        return;
      }
      streamStalledOrErrored = true;
      const errMsg = err instanceof Error ? err.message : String(err);
      const isStall = errMsg.startsWith("STREAM_STALL");
      emitLog({
        attempt: 1,
        mode: "stream",
        phase: isStall ? "stall" : "error",
        elapsedMs: Date.now() - startedAt,
        chars: accumulated.length,
        message: isStall
          ? `Stream stalled after ${accumulated.length} chars; falling back to non-streaming`
          : `Stream failed (${errMsg}); falling back to non-streaming`,
        timestamp: new Date().toISOString(),
      });
    }

    // Attempt 2+: Non-streaming fallback with exponential backoff.
    if (!streamSucceeded && streamStalledOrErrored && !clientClosed) {
      try {
        const finalOutput = await runSyncWithRetries(
          ai,
          rawText,
          systemInstruction,
          2,
          startedAt,
          emitLog,
          abortController.signal
        );
        sendEvent("replace", { text: finalOutput });
        sendEvent("done", {
          mode: "sync",
          fallbackUsed: true,
          text: finalOutput,
          diagnostics,
        });
      } catch (err) {
        const errInfo = formatErrorMessage(err);
        sendEvent("error", {
          status: errInfo.status,
          error: errInfo.message,
          diagnostics,
        });
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  });

  // Direct non-streaming endpoint for client-side fallback when SSE drops mid-flight.
  app.post("/api/tidy/sync", async (req, res) => {
    const rawText = typeof req.body?.text === "string" ? req.body.text : "";
    if (!rawText.trim()) {
      res.status(400).json({ error: "Cannot tidy an empty note." });
      return;
    }
    if (rawText.length > MAX_INPUT_CHARS) {
      res.status(413).json({ error: "Note is too long to tidy in one pass." });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or place it in gemini.key next to server.ts.",
      });
      return;
    }

    const abortController = new AbortController();
    req.on("close", () => abortController.abort());

    const diagnostics: DiagnosticEntry[] = [];
    const startedAt = Date.now();
    const lang = detectMajorityScript(rawText);
    const systemInstruction = buildSystemInstruction(lang);

    try {
      const output = await runSyncWithRetries(
        ai,
        rawText,
        systemInstruction,
        1,
        startedAt,
        (entry) => {
          diagnostics.push(entry);
          console.log(`[tidy-sync] #${entry.attempt} (${entry.phase}) +${entry.elapsedMs}ms ${entry.chars}c — ${entry.message}`);
        },
        abortController.signal
      );
      res.json({ text: output, mode: "sync", fallbackUsed: true, diagnostics });
    } catch (err) {
      const errInfo = formatErrorMessage(err);
      res.status(errInfo.status).json({ error: errInfo.message, diagnostics });
    }
  });

  // Document-aware edit endpoint: accepts an indexed block map of the note plus the exact
  // spot the user right-clicked, and returns structured atomic patch ops so any natural
  // instruction works across blocks (e.g. moving a bullet into a table, editing a cell
  // referenced from a heading, changing a number, adding/removing rows, or deleting).
  const EDIT_PATCH_SCHEMA = {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description:
          "Very short 2-6 word summary of what changed (e.g. 'Updated Write-Through latency', 'Added bullet to table').",
      },
      ops: {
        type: "array",
        description:
          "Atomic edit operations referencing ORIGINAL 0-based blockIndex values from the document map.",
        items: {
          type: "object",
          properties: {
            op: {
              type: "string",
              enum: ["updateCell", "replaceBlock", "deleteBlock", "insertAt", "replaceSelection"],
              description: "Edit operation kind.",
            },
            blockIndex: {
              type: "integer",
              description:
                "0-based index of the original block (required for updateCell, replaceBlock, deleteBlock, replaceSelection).",
            },
            index: {
              type: "integer",
              description:
                "0-based insertion slot for insertAt (0 = before first block, blockCount = after last block).",
            },
            section: {
              type: "string",
              enum: ["head", "body"],
              description: "For updateCell: 'head' for column header, 'body' for data row.",
            },
            rowIndex: {
              type: "integer",
              description: "For updateCell when section='body': 0-based data row index.",
            },
            colIndex: {
              type: "integer",
              description: "For updateCell: 0-based column index.",
            },
            value: {
              type: "string",
              description: "For updateCell: new plain/inline-Markdown value for that single table cell.",
            },
            markdown: {
              type: "string",
              description:
                "For replaceBlock or insertAt: replacement or newly inserted Markdown without outer code fences. For tables, return the complete Markdown table (| Col | Col | with | --- | --- |).",
            },
            oldText: {
              type: "string",
              description: "For replaceSelection: exact substring inside the target block to replace.",
            },
            newText: {
              type: "string",
              description: "For replaceSelection: replacement text for oldText (empty string deletes it).",
            },
          },
          required: ["op"],
        },
      },
    },
    required: ["summary", "ops"],
  };

  function sanitizeServerOps(rawOps: unknown, blockCount: number) {
    if (!Array.isArray(rawOps)) return [];
    const out: Record<string, unknown>[] = [];
    for (const item of rawOps) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const op = rec.op;
      if (op === "updateCell") {
        const blockIndex = Number(rec.blockIndex);
        const colIndex = Number(rec.colIndex);
        const section = rec.section === "head" ? "head" : "body";
        const rowIndex = section === "head" ? 0 : Number(rec.rowIndex ?? 0);
        if (
          Number.isInteger(blockIndex) &&
          blockIndex >= 0 &&
          blockIndex < blockCount &&
          Number.isInteger(colIndex) &&
          colIndex >= 0 &&
          Number.isInteger(rowIndex) &&
          rowIndex >= 0 &&
          typeof rec.value === "string"
        ) {
          out.push({ op, blockIndex, section, rowIndex, colIndex, value: rec.value });
        }
      } else if (op === "replaceBlock") {
        const blockIndex = Number(rec.blockIndex);
        if (
          Number.isInteger(blockIndex) &&
          blockIndex >= 0 &&
          blockIndex < blockCount &&
          typeof rec.markdown === "string"
        ) {
          out.push({ op, blockIndex, markdown: stripOuterFence(rec.markdown) });
        }
      } else if (op === "deleteBlock") {
        const blockIndex = Number(rec.blockIndex);
        if (Number.isInteger(blockIndex) && blockIndex >= 0 && blockIndex < blockCount) {
          out.push({ op, blockIndex });
        }
      } else if (op === "insertAt") {
        const index = Number(rec.index);
        if (Number.isInteger(index) && typeof rec.markdown === "string" && rec.markdown.trim()) {
          out.push({
            op,
            index: Math.max(0, Math.min(blockCount, index)),
            markdown: stripOuterFence(rec.markdown),
          });
        }
      } else if (op === "replaceSelection") {
        const blockIndex = Number(rec.blockIndex);
        if (
          Number.isInteger(blockIndex) &&
          blockIndex >= 0 &&
          blockIndex < blockCount &&
          typeof rec.oldText === "string" &&
          rec.oldText.length > 0 &&
          typeof rec.newText === "string"
        ) {
          out.push({ op, blockIndex, oldText: rec.oldText, newText: rec.newText });
        }
      }
    }
    return out;
  }

  app.post("/api/edit", async (req, res) => {
    const noteText = typeof req.body?.noteText === "string" ? req.body.noteText : "";
    const selectedText = typeof req.body?.selectedText === "string" ? req.body.selectedText : "";
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
    const rawMode = req.body?.mode;
    const mode =
      rawMode === "selection" || rawMode === "insert" || rawMode === "table"
        ? rawMode
        : "block";
    const targetType = typeof req.body?.targetType === "string" ? req.body.targetType : mode;
    const beforeContext =
      typeof req.body?.beforeContext === "string" ? req.body.beforeContext.slice(-2000) : "";
    const afterContext =
      typeof req.body?.afterContext === "string" ? req.body.afterContext.slice(0, 2000) : "";
    const pointedMarkdown =
      typeof req.body?.pointedMarkdown === "string" ? req.body.pointedMarkdown : "";
    const pointerSummary =
      typeof req.body?.pointerSummary === "string" ? req.body.pointerSummary : "";
    const documentMap =
      typeof req.body?.documentMap === "string" ? req.body.documentMap.slice(0, 28000) : "";
    const targetDescription =
      typeof req.body?.targetDescription === "string" ? req.body.targetDescription : "";
    const blockCount = Number.isInteger(Number(req.body?.blockCount))
      ? Math.max(0, Number(req.body.blockCount))
      : 0;
    const rawTableMeta = req.body?.tableMeta;
    const tableMeta =
      rawTableMeta && typeof rawTableMeta === "object"
        ? {
            section: rawTableMeta.section === "head" ? "head" : "body",
            rowIndex: Number.isFinite(Number(rawTableMeta.rowIndex))
              ? Number(rawTableMeta.rowIndex)
              : 0,
            colIndex: Number.isFinite(Number(rawTableMeta.colIndex))
              ? Number(rawTableMeta.colIndex)
              : 0,
            header: typeof rawTableMeta.header === "string" ? rawTableMeta.header : "",
            cellValue: typeof rawTableMeta.cellValue === "string" ? rawTableMeta.cellValue : "",
          }
        : null;

    if (!instruction) {
      res.status(400).json({ error: "Please enter what you want to change." });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or place it in gemini.key next to server.ts.",
      });
      return;
    }

    const abortController = new AbortController();
    req.on("close", () => abortController.abort());

    const lang = detectMajorityScript(pointedMarkdown || noteText || selectedText);

    // Primary path: whole-document edit with exact hidden <<<POINTER>>> marker.
    // The model receives the ENTIRE note so it can add, delete, move, or rewrite
    // any idea anywhere in the note, using <<<POINTER>>> purely to know where
    // the user was pointing when they right-clicked.
    if (pointedMarkdown) {
      if (pointedMarkdown.length > MAX_INPUT_CHARS) {
        res.status(413).json({ error: "Note is too long to edit in one pass." });
        return;
      }

      const systemInstruction = `You are a meticulous textbook note editor. The user is viewing their entire note as a single document and right-clicked at a specific spot inside it, then told you what to change.

Inside the note below, the exact spot where the user's cursor was pointing is marked with the invisible token <<<POINTER>>>.
Understand what "this" / "here" / "it" refers to based on the request and <<<POINTER>>>:
- If <<<POINTER>>> sits right before a list number or bullet (like <<<POINTER>>>3. or <<<POINTER>>>- ), the user clicked directly on that list marker itself (e.g. changing its number, fixing numbering, turning it into a bullet/paragraph, or editing that item).
- For small edits ("make this lower", "change this number", "delete this word", or brief typo fixes like "3 نه پ" / "X not Y"), "this" means the exact word, number, list marker, or table cell marked by <<<POINTER>>> (or an obvious matching typo right next to it).
- For idea/structure edits ("add this to my chart", "move this up", "make this simpler", "delete this line"), "this" means the entire line, bullet, callout, or paragraph containing <<<POINTER>>>.
- Treat "chart" and "table" as synonyms referring to the Markdown table in the note.

Critical Rules:
1. ALWAYS execute the user's instruction directly and visibly — never return the document unchanged when the user asked for a real change.
   - Example: "add this to my chart" when pointing at a bullet below/above a table -> incorporate the bullet's idea directly into that Markdown table (add a new row or new column, whichever fits naturally) and REMOVE the duplicate bullet unless the user asks to keep it.
   - Example: "instead of higher make it lower" -> change that specific word/cell only.
   - Example: "make this paragraph simpler" -> simplify that paragraph clearly.
   - Example: "delete this line" -> remove that line.
2. Return the ENTIRE updated Markdown document from the very first line to the very last line.
3. NEVER include the token <<<POINTER>>> anywhere in your output.
4. Preserve every line, heading, table cell, bullet, callout, number, unit, backtick token (\`MIPI\`, \`±5V\`, etc.), and HTML span (<span data-size="..." data-indent="...">...</span>) that is NOT involved in fulfilling the user's instruction.
5. Keep the exact language of the note (${lang === "fa" ? "Persian (Farsi) — keep all Latin technical terms untranslated in backticks like `LCD`, `MIPI`, `±5V`" : "English"}).
6. NEVER flatten a table into prose; always output real Markdown tables (| Col | Col | with | --- | --- |).
7. Do NOT add explanations, greetings, meta-commentary, or outer triple-backtick markdown fences.
8. Only if the user explicitly asks to delete/clear the ENTIRE note, return EXACTLY: <<DELETE>>`;

      const promptInput = `Pointed spot: ${pointerSummary || "marked by <<<POINTER>>> inside the document"}

User instruction:
${instruction}

Full document (with <<<POINTER>>> marking where the user right-clicked):
${pointedMarkdown}`;

      const startedAt = Date.now();
      try {
        const output = await runSyncWithRetries(
          ai,
          promptInput,
          systemInstruction,
          1,
          startedAt,
          (entry) => {
            console.log(`[edit-doc] #${entry.attempt} (${entry.phase}) +${entry.elapsedMs}ms ${entry.chars}c — ${entry.message}`);
          },
          abortController.signal
        );
        const stripped = stripOuterFence(output)
          .replace(/^[ \t]*<<<POINTER>>>[ \t]*\n?/gm, "")
          .replace(/ <<<POINTER>>> /g, " ")
          .replaceAll("<<<POINTER>>>", "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();

        if (!stripped) {
          throw new Error("The AI returned an empty response. Your note was kept unchanged.");
        }
        const deleted = stripped === "<<DELETE>>";
        res.json({
          text: deleted ? "" : stripped,
          deleted,
          fullDocument: true,
        });
        return;
      } catch (err) {
        const errInfo = formatErrorMessage(err);
        res.status(errInfo.status).json({ error: errInfo.message });
        return;
      }
    }

    // Secondary path: document-wide multi-operation structured patch.
    if (documentMap) {
      const systemInstruction = `You are a precise textbook note editor. The user right-clicked anywhere in their note and gave a natural-language instruction. You receive the numbered block map of the note (0-based [block i] indices, with table headers and row/col coordinates) and the exact spot the user right-clicked.

Your job is to return a minimal JSON patch ({ summary, ops }) that performs EXACTLY what the user asked — even if the change targets a DIFFERENT block or MULTIPLE blocks near where they clicked.

Rules:
- Keep the exact language of the note (${lang === "fa" ? "Persian (Farsi) — keep Latin technical terms untranslated in backticks like `LCD`, `MIPI`, `±5V`" : "English"}).
- Preserve every untouched number, unit, name, and technical term.
- Always reference ORIGINAL 0-based blockIndex values from the document map (indices do NOT shift between ops in the same patch).
- Scale the extent of change strictly to what the user asks:
  - A tiny request (e.g. "make higher lower", "change 8ms to 12ms") changes ONLY that exact word/number/cell.
  - A cross-block request (e.g. "add this to my chart", "move this above the table") edits ONLY the involved blocks inside the active area (or note if explicitly referenced).
  - A broad request (e.g. "rewrite this section", "simplify this area", "turn this into a table", "delete this whole area") updates or deletes all blocks in the active area cleanly.
- Make the SMALLEST clean set of ops:
  - To change 1 or more cells inside an existing table (e.g. "instead of higher make it lower", "change the number of the first one to 12ms"), emit "updateCell" with exact blockIndex, section ('head' or 'body'), rowIndex (0-based data row), colIndex (0-based column), and value. You can emit multiple updateCell ops in one patch.
  - To add/remove rows or columns in a table, or merge external info into a table, emit "replaceBlock" on the table block with the COMPLETE updated Markdown table (| Header | ... | and | --- | --- |). Never flatten a table into prose.
  - To move/fold a clicked bullet or note into a nearby table/chart (e.g. "add this to my chart"), emit "replaceBlock" on the table to incorporate the item cleanly AND "deleteBlock" on the bullet (unless the user asked to keep/copy it).
  - If the user clicks a heading, bullet, or any neighboring block and refers to a value in a nearby table (e.g. "change the number of the first one", "make higher into lower"), DO modify that table block instead of forcing the edit into the clicked heading!
  - To replace a short phrase inside a text block while keeping its formatting, emit "replaceSelection" with exact oldText and newText.
  - To rewrite/reformat a block (or replace it with multiple blocks), emit "replaceBlock" with valid Markdown (no outer code fences).
  - To remove a block or table, emit "deleteBlock".
  - To add new content before/after a block or at an insertion point, emit "insertAt" with 0-based index (0 = before block 0, ${blockCount} = after last block) and valid Markdown.
  - Return a concise 2-6 word "summary" describing the actual change.
  - NEVER modify blocks unrelated to the user's instruction.`;

      const promptInput = `Document map (${blockCount} blocks total, 0-based indices):
${documentMap}

Where the user right-clicked:
${targetDescription || `Block index/mode: ${mode} (${targetType})`}
${selectedText && mode === "selection" ? `Selected phrase: ${JSON.stringify(selectedText)}` : ""}

User instruction:
${instruction}`;

      const startedAt = Date.now();
      let lastError: unknown = new Error("Edit request failed");
      for (let retry = 0; retry <= SYNC_MAX_RETRIES; retry++) {
        if (abortController.signal.aborted) {
          res.end();
          return;
        }
        try {
          const interaction = await ai.interactions.create({
            model: SINGLE_MODEL,
            input: promptInput,
            system_instruction: systemInstruction,
            store: false,
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: EDIT_PATCH_SCHEMA,
            },
          });
          const rawJson = (interaction.output_text ?? "").trim();
          const parsed = JSON.parse(rawJson) as { summary?: unknown; ops?: unknown };
          const ops = sanitizeServerOps(parsed?.ops, blockCount);
          const summary =
            typeof parsed?.summary === "string" && parsed.summary.trim()
              ? parsed.summary.trim().slice(0, 80)
              : "Updated";

          if (ops.length === 0) {
            throw new Error("The AI did not produce any valid changes for that request.");
          }

          console.log(
            `[edit] #${retry + 1} (patch) +${Date.now() - startedAt}ms ${ops.length} ops — ${summary}`
          );
          res.json({ ops, summary });
          return;
        } catch (err) {
          lastError = err;
          const errInfo = formatErrorMessage(err);
          console.log(`[edit] #${retry + 1} (error) +${Date.now() - startedAt}ms — ${errInfo.message}`);
          if (errInfo.status === 400 || errInfo.status === 403 || errInfo.status === 404) {
            res.status(errInfo.status).json({ error: errInfo.message });
            return;
          }
          if (retry < SYNC_MAX_RETRIES && !abortController.signal.aborted) {
            await sleep(BASE_BACKOFF_MS * Math.pow(2, retry));
          }
        }
      }
      const errInfo = formatErrorMessage(lastError);
      res.status(errInfo.status).json({ error: errInfo.message });
      return;
    }

    // Legacy single-target fallback (kept for compatibility if called without documentMap).
    const contextExcerpt = noteText.slice(0, 6000);
    const systemInstruction = `You are a precise inline textbook note editor. The user right-clicked on a specific spot in their note and told you what to change, add, or delete there. Apply the instruction using the location context and return ONLY the resulting Markdown for that exact spot.

Strict Rules:
- Keep the exact language of the note (${lang === "fa" ? "Persian (Farsi) — keep Latin technical terms untranslated in backticks like `LCD`, `MIPI`, `±5V`" : "English"}).
- Preserve every number, unit, name, and technical term unless the user explicitly asks to change or remove them.
- Return ONLY the replacement (or newly inserted) Markdown text for the target location — no preamble, no explanations, no outer triple-backtick fences.
- If the user asks to DELETE, REMOVE, or CLEAR the target (and nothing replaces it), return EXACTLY this single token: <<DELETE>>
- If the user asks to ADD new content, keep the original target snippet (unless told to replace it) and append the new properly formatted Markdown right below or beside it (in insert mode, return only the new Markdown to insert).
- When editing a TABLE (mode=table): return the complete updated Markdown table (| Col | Col | with | --- | --- | separator). If the user asks to delete the entire table, return <<DELETE>>.
- NEVER flatten a table into prose; use real Markdown tables (| Col | Col |) whenever tabular data is requested.`;

    const neighborSection = [
      beforeContext ? `Immediately BEFORE this spot:\n"""\n${beforeContext}\n"""` : "",
      afterContext ? `Immediately AFTER this spot:\n"""\n${afterContext}\n"""` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    let promptInput: string;
    if (mode === "insert") {
      promptInput = `Full note context:\n"""\n${contextExcerpt}\n"""\n\n${neighborSection}\n\nTarget location: cursor insertion point (no existing text is being replaced).\n\nUser instruction (generate new Markdown to add right here):\n${instruction}`;
    } else if (mode === "table" && tableMeta) {
      const cellDesc =
        tableMeta.section === "head"
          ? `header cell in column ${tableMeta.colIndex + 1} ("${tableMeta.header}")`
          : `body cell at row ${tableMeta.rowIndex + 1}, column ${tableMeta.colIndex + 1} (header: "${tableMeta.header}", current value: "${tableMeta.cellValue}")`;
      promptInput = `Full note context:\n"""\n${contextExcerpt}\n"""\n\n${neighborSection}\n\nTarget location: Markdown table — user right-clicked on ${cellDesc}.\nCurrent table Markdown:\n"""\n${selectedText}\n"""\n\nUser instruction:\n${instruction}`;
    } else {
      promptInput = `Full note context:\n"""\n${contextExcerpt}\n"""\n\n${neighborSection}\n\nTarget location: ${targetType} (${mode === "selection" ? "highlighted substring inside the block" : "entire block"}).\nTarget snippet:\n"""\n${selectedText}\n"""\n\nUser instruction:\n${instruction}`;
    }

    const startedAt = Date.now();
    try {
      const output = await runSyncWithRetries(
        ai,
        promptInput,
        systemInstruction,
        1,
        startedAt,
        (entry) => {
          console.log(`[edit] #${entry.attempt} (${entry.phase}) +${entry.elapsedMs}ms ${entry.chars}c — ${entry.message}`);
        },
        abortController.signal
      );
      const cleaned = stripOuterFence(output);
      const deleted = cleaned.trim() === "<<DELETE>>";
      res.json({ text: deleted ? "" : cleaned, deleted });
    } catch (err) {
      const errInfo = formatErrorMessage(err);
      res.status(errInfo.status).json({ error: errInfo.message });
    }
  });

  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.resolve(distDir, "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);
  attachLiveSttWebSocketServer(httpServer, readApiKey);

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(
      `Matn server running at http://localhost:${PORT} (model: ${SINGLE_MODEL}, stt: ${LIVE_STT_MODEL})`
    );
  });
}

startServer().catch((err) => {
  console.error("Failed to start Matn server:", err);
  process.exit(1);
});
