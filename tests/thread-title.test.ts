import { describe, expect, it } from "vitest";
import {
  DEFAULT_FALLBACK_THREAD_TITLE,
  DEFAULT_PENDING_THREAD_TITLE,
  deriveFallbackThreadTitle,
  isPlaceholderThreadTitle,
} from "../src/discord/thread-title.js";

describe("thread title fallbacks", () => {
  it("detects T3 Code placeholder titles", () => {
    expect(isPlaceholderThreadTitle(DEFAULT_PENDING_THREAD_TITLE)).toBe(true);
    expect(isPlaceholderThreadTitle("  new thread ")).toBe(true);
    expect(isPlaceholderThreadTitle("Nuevo hilo")).toBe(true);
    expect(isPlaceholderThreadTitle("")).toBe(true);
    expect(isPlaceholderThreadTitle(undefined)).toBe(true);
    expect(isPlaceholderThreadTitle("Revisa el pedido 1234")).toBe(false);
  });

  it("derives a concise title from a normal prompt", () => {
    expect(
      deriveFallbackThreadTitle(
        "Revisa por qué hoy se marcó como entregado este pedido y dime qué pasó con el transportista",
      ),
    ).toBe("Revisa por qué hoy se marcó como entregado este pedido…");
  });

  it("uses a short first sentence intact and strips markdown", () => {
    expect(
      deriveFallbackThreadTitle(
        "**Revisa el pedido 1234.** Luego confirma el estado en el panel.",
      ),
    ).toBe("Revisa el pedido 1234.");
  });

  it("ignores Discord attachment blocks and slash command prefixes", () => {
    expect(
      deriveFallbackThreadTitle(
        "[Discord attachments saved locally — inspect with file reader:\n- /tmp/a.ogg\n]",
      ),
    ).toBe("");
    expect(
      deriveFallbackThreadTitle(
        "/check Estás corriendo la revisión diaria de pedidos para Tienda Ejemplo",
      ),
    ).toBe("Estás corriendo la revisión diaria de pedidos para Tienda…");
  });

  it("trims URLs and mentions and caps the length", () => {
    const title = deriveFallbackThreadTitle(
      "Mira https://example.com/very/long/path <@123456789012345678> y `arregla` la transcripción de notas de voz en Discord",
    );
    expect(title).toBe("Mira y arregla la transcripción de notas de voz en Discord");
    expect(title.length).toBeLessThanOrEqual(61);
    expect(DEFAULT_FALLBACK_THREAD_TITLE).toBe("T3 Code Session");
  });
});
