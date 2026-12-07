import { describe, expect, it } from "vitest";
import { describeGeminiError } from "../server/modules/settings/settings.service.ts";

describe("describeGeminiError", () => {
  it("redacts an API key from the error message", () => {
    const description = describeGeminiError(
      new Error("Request failed for secret-key-123"),
      "secret-key-123",
    );

    expect(description.errMessage).toBe("Request failed for [REDACTED]");
    expect(description.errMessage).not.toContain("secret-key-123");
  });

  it("exposes a network code from the error cause", () => {
    const cause = Object.assign(new Error("Connection timed out"), {
      code: "ETIMEDOUT",
    });
    const description = describeGeminiError(
      new Error("Gemini request failed", { cause }),
      "api-key",
    );

    expect(description.causeCode).toBe("ETIMEDOUT");
  });

  it("does not throw for non-Error values", () => {
    expect(() => describeGeminiError("failure", "api-key")).not.toThrow();
    expect(() => describeGeminiError(undefined, "api-key")).not.toThrow();
  });
});
