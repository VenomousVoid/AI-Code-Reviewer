import { GoogleGenAI } from "@google/genai";
import type { SettingsKeyStatus } from "@shared/schemas.ts";
import { getConfig } from "../../config.ts";
import { encryptSecret } from "../../infra/crypto.ts";
import { AppError } from "../../infra/errors.ts";
import { logger } from "../../infra/logger.ts";
import { settingsRepository } from "./settings.repository.ts";

export type GeminiKeyValidator = (
  apiKey: string,
  model: string,
) => Promise<void>;

export interface GeminiErrorDescription {
  errName: string | undefined;
  errStatus: number | undefined;
  errCode: string | number | undefined;
  errMessage: string | undefined;
  causeName: string | undefined;
  causeCode: string | number | undefined;
  causeMessage: string | undefined;
}

function readErrorProperty(value: unknown, property: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  return (value as Record<string, unknown>)[property];
}

function redactApiKey(value: string, apiKey: string): string {
  return apiKey.length > 0 ? value.split(apiKey).join("[REDACTED]") : value;
}

function readSafeString(value: unknown, apiKey: string): string | undefined {
  return typeof value === "string" ? redactApiKey(value, apiKey) : undefined;
}

function readSafeCode(
  value: unknown,
  apiKey: string,
): string | number | undefined {
  if (typeof value === "number") {
    return value;
  }
  return readSafeString(value, apiKey);
}

function truncateMessage(value: string | undefined): string | undefined {
  return value?.slice(0, 500);
}

export function describeGeminiError(
  err: unknown,
  apiKey: string,
): GeminiErrorDescription {
  const cause = readErrorProperty(err, "cause");
  return {
    errName: readSafeString(readErrorProperty(err, "name"), apiKey),
    errStatus:
      typeof readErrorProperty(err, "status") === "number"
        ? (readErrorProperty(err, "status") as number)
        : undefined,
    errCode: readSafeCode(readErrorProperty(err, "code"), apiKey),
    errMessage: truncateMessage(
      readSafeString(readErrorProperty(err, "message"), apiKey),
    ),
    causeName: readSafeString(readErrorProperty(cause, "name"), apiKey),
    causeCode: readSafeCode(readErrorProperty(cause, "code"), apiKey),
    causeMessage: truncateMessage(
      typeof cause === "string"
        ? redactApiKey(cause, apiKey)
        : readSafeString(readErrorProperty(cause, "message"), apiKey),
    ),
  };
}

export const defaultGeminiKeyValidator: GeminiKeyValidator = async (
  apiKey,
  model,
) => {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  try {
    await ai.models.get({ model });
  } catch (err: unknown) {
    logger.warn(
      { ...describeGeminiError(err, apiKey), model },
      "Gemini key validation failed",
    );
    const message = err instanceof Error ? err.message : String(err);
    const status =
      typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;

    if (
      status === 400 ||
      status === 401 ||
      status === 403 ||
      /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|unauthenticated/i.test(
        message,
      )
    ) {
      throw new AppError(
        400,
        "INVALID_GEMINI_KEY",
        "The provided Gemini API key was rejected by Google.",
      );
    }
    throw new AppError(
      502,
      "GEMINI_VALIDATION_UNAVAILABLE",
      "Unable to verify the Gemini API key right now. Please try again.",
    );
  }
};

export function createSettingsService(
  validator: GeminiKeyValidator = defaultGeminiKeyValidator,
) {
  return {
    async getKeyStatus(userId: string): Promise<SettingsKeyStatus> {
      const existing = await settingsRepository.findByUserId(userId);
      if (!existing) {
        return { hasKey: false, last4: null, updatedAt: null };
      }
      return {
        hasKey: true,
        last4: existing.last4,
        updatedAt: existing.updatedAt.toISOString(),
      };
    },

    async saveGeminiKey(
      userId: string,
      apiKey: string,
    ): Promise<SettingsKeyStatus> {
      const config = getConfig();
      if (!config.encryptionKey) {
        throw new AppError(
          503,
          "SERVER_NOT_CONFIGURED",
          "Server is not configured.",
        );
      }

      const trimmed = apiKey.trim();
      await validator(trimmed, config.geminiModel);

      const keyVersion = 1;
      const encrypted = encryptSecret(
        trimmed,
        { userId, keyVersion, purpose: "gemini_key" },
        config.encryptionKey,
      );
      const last4 = trimmed.slice(-4);

      const saved = await settingsRepository.upsertForUser({
        userId,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        keyVersion,
        last4,
      });

      return {
        hasKey: true,
        last4: saved.last4,
        updatedAt: saved.updatedAt.toISOString(),
      };
    },

    async deleteGeminiKey(userId: string): Promise<SettingsKeyStatus> {
      await settingsRepository.deleteForUser(userId);
      return { hasKey: false, last4: null, updatedAt: null };
    },
  };
}

export const settingsService = createSettingsService();
