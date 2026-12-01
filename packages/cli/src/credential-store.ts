
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export interface OpenAiCredentials {
  /** OpenAI-compatible API endpoint, including /v1 when required. */
  baseURL?: string;
  /** Optional for local or custom endpoints that do not require authentication. */
  apiKey?: string;
}

export interface ScoutCredentialStore {
  version: 1;
  openai?: OpenAiCredentials;
}

const DEFAULT_CREDENTIALS_DIR = ".scout";
const DEFAULT_CREDENTIALS_FILE = "credentials.json";

/**
 * Resolves the credentials file location.
 * SCOUT_CREDENTIALS_FILE is intended for custom deployments and testing.
 */
export function credentialsFilePath(): string {
  const override = process.env.SCOUT_CREDENTIALS_FILE?.trim();
  if (override) return path.resolve(override);

  return path.join(os.homedir(), DEFAULT_CREDENTIALS_DIR, DEFAULT_CREDENTIALS_FILE);
}

function normaliseOpenAiCredentials(value: unknown): OpenAiCredentials | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;

  const input = value as Record<string, unknown>;
  const baseURL = typeof input.baseURL === "string" ? input.baseURL.trim() : "";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";

  if (!baseURL && !apiKey) return undefined;

  return {
    ...(baseURL ? { baseURL } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
}

/**
 * Reads the persisted credentials. Missing or malformed files are treated as
 * an empty store; callers can still use environment-based configuration.
 */
export function readCredentialStore(): ScoutCredentialStore {
  try {
    const raw = fs.readFileSync(credentialsFilePath(), "utf8");
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { version: 1 };
    }

    const input = parsed as Record<string, unknown>;
    const openai = normaliseOpenAiCredentials(input.openai);

    return {
      version: 1,
      ...(openai ? { openai } : {}),
    };
  } catch {
    return { version: 1 };
  }
}

/**
 * Writes credentials atomically and restricts access to the owner on POSIX.
 * The file is deliberately stored outside the project/repository.
 */
export function writeCredentialStore(store: ScoutCredentialStore): void {
  const filePath = credentialsFilePath();
  const directory = path.dirname(filePath);

  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  // Re-apply permissions in case the directory already existed.
  try {
    fs.chmodSync(directory, 0o700);
  } catch {
    // Filesystem may not support POSIX permissions (e.g. Windows).
  }

  const openai = normaliseOpenAiCredentials(store.openai);
  const data: ScoutCredentialStore = {
    version: 1,
    ...(openai ? { openai } : {}),
  };

  const temporaryPath = `${filePath}.${process.pid}.tmp`;

  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    try {
      fs.chmodSync(temporaryPath, 0o600);
    } catch {
      // Best effort on filesystems without POSIX permissions.
    }

    fs.renameSync(temporaryPath, filePath);

    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best effort on filesystems without POSIX permissions.
    }
  } finally {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {
      // Ignore cleanup errors; preserve the original write error.
    }
  }
}

/**
 * Environment variables take precedence over persisted values.
 * Empty environment variables are treated as unset.
 */
export function resolveOpenAiCredentials(): OpenAiCredentials {
  const saved = readCredentialStore().openai;

  const envBaseURL = process.env.OPENAI_BASE_URL?.trim();
  const envApiKey = process.env.OPENAI_API_KEY?.trim();

  return {
    ...(envBaseURL || saved?.baseURL
      ? { baseURL: envBaseURL || saved!.baseURL }
      : {}),
    ...(envApiKey || saved?.apiKey
      ? { apiKey: envApiKey || saved!.apiKey }
      : {}),
  };
}
