import crypto from "node:crypto";
import path from "node:path";
import {
  atomicWriteJsonSync,
  loadSettings,
  readJsonSafeSync,
} from "./fs-lock";

export interface TranslationResult {
  ok: boolean;
  translated: string;
  cached: boolean;
  provider: "builtin" | "custom" | "passthrough";
  error?: string;
}

interface CacheFile {
  entries: Record<string, { text: string; updatedAt: number }>;
}

const MAX_CACHE_ENTRIES = 600;
const MAX_INPUT_CHARS = 12_000;
const CHUNK_CHAR_LIMIT = 2400;

function getCachePath(dataDir: string): string {
  return path.join(dataDir, "translations_cache.json");
}

function makeCacheKey(text: string, targetLang: string, providerKey: string): string {
  return crypto
    .createHash("sha256")
    .update(`${providerKey}::${targetLang}::${text}`)
    .digest("hex")
    .slice(0, 24);
}

function splitIntoChunks(text: string, limit = CHUNK_CHAR_LIMIT): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  const paragraphs = text.split(/(\r?\n){2,}/);
  let current = "";

  const pushCurrent = () => {
    if (current) {
      chunks.push(current);
      current = "";
    }
  };

  for (const part of paragraphs) {
    if (!part) continue;
    if (current.length + part.length <= limit) {
      current += part;
      continue;
    }
    pushCurrent();
    if (part.length <= limit) {
      current = part;
      continue;
    }
    // Split long line/paragraph on single newlines or hard slice
    const lines = part.split(/(\r?\n)/);
    for (const line of lines) {
      if (current.length + line.length <= limit) {
        current += line;
      } else if (line.length <= limit) {
        pushCurrent();
        current = line;
      } else {
        pushCurrent();
        for (let i = 0; i < line.length; i += limit) {
          chunks.push(line.slice(i, i + limit));
        }
      }
    }
  }
  pushCurrent();
  return chunks.length > 0 ? chunks : [text.slice(0, limit)];
}

async function translateViaGoogleGtx(chunk: string, targetLang: string): Promise<string> {
  const url =
    `https://translate.googleapis.com/translate_a/single` +
    `?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(chunk)}`;
  const resp = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6500),
  });
  if (!resp.ok) {
    throw new Error(`Translation HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as unknown[];
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Unexpected translation response format");
  }
  return (data[0] as unknown[])
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
    .join("");
}

async function translateViaCustomEndpoint(
  text: string,
  targetLang: string,
  endpoint: string,
  apiKey: string,
  model: string,
): Promise<string> {
  const cleanBase = endpoint.replace(/\/+$/, "");
  const url = cleanBase.endsWith("/chat/completions")
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const langLabel = targetLang === "en" ? "English" : "Simplified Chinese (简体中文)";
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const resp = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: model || "gpt-4o-mini",
      temperature: 0.1,
      messages: [
        {
          role: "system",
          content:
            `Translate the technical developer text accurately into ${langLabel}. ` +
            "Preserve code identifiers, file paths, Markdown formatting, and CLI flags verbatim. Output only the translation.",
        },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`Custom translation HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const out = json.choices?.[0]?.message?.content?.trim();
  if (!out) throw new Error("Empty response from custom translation endpoint");
  return out;
}

/**
 * Translates English reasoning, skills, or prompts into Chinese (or English)
 * with SHA-256 disk caching so repeated clicks cost 0 network latency.
 */
export async function translateText(
  rawText: string,
  dataDir: string,
  opts?: { targetLang?: "zh-CN" | "en" },
): Promise<TranslationResult> {
  const targetLang = opts?.targetLang || "zh-CN";
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, translated: "", cached: true, provider: "passthrough" };
  }

  const truncatedSuffix =
    trimmed.length > MAX_INPUT_CHARS ? "\n\n...(text too long; translated first 12,000 characters)" : "";
  const clipped = trimmed.slice(0, MAX_INPUT_CHARS);

  const settings = loadSettings(dataDir);
  const useCustom = Boolean(settings.translationEndpoint);
  const providerKey = useCustom ? `custom:${settings.translationModel}` : "builtin";
  const cacheKey = makeCacheKey(clipped, targetLang, providerKey);
  const cachePath = getCachePath(dataDir);
  const cache = readJsonSafeSync<CacheFile>(cachePath, { entries: {} });
  if (!cache.entries || typeof cache.entries !== "object") cache.entries = {};

  const hit = cache.entries[cacheKey];
  if (hit && typeof hit.text === "string" && hit.text) {
    return {
      ok: true,
      translated: hit.text + truncatedSuffix,
      cached: true,
      provider: useCustom ? "custom" : "builtin",
    };
  }

  try {
    let translated = "";
    if (useCustom) {
      translated = await translateViaCustomEndpoint(
        clipped,
        targetLang,
        settings.translationEndpoint,
        settings.translationApiKey,
        settings.translationModel,
      );
    } else {
      const chunks = splitIntoChunks(clipped);
      const parts: string[] = [];
      for (const chunk of chunks) {
        parts.push(await translateViaGoogleGtx(chunk, targetLang));
      }
      translated = parts.join("");
    }

    cache.entries[cacheKey] = { text: translated, updatedAt: Date.now() };
    const keys = Object.keys(cache.entries);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (cache.entries[a]?.updatedAt || 0) - (cache.entries[b]?.updatedAt || 0))
        .slice(0, keys.length - MAX_CACHE_ENTRIES)
        .forEach((k) => {
          delete cache.entries[k];
        });
    }
    atomicWriteJsonSync(cachePath, cache);

    return {
      ok: true,
      translated: translated + truncatedSuffix,
      cached: false,
      provider: useCustom ? "custom" : "builtin",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      translated: "",
      cached: false,
      provider: useCustom ? "custom" : "builtin",
      error: `Translation service temporarily unavailable (${msg}); configure a custom endpoint in Settings or check your network.`,
    };
  }
}
