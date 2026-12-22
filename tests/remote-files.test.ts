import { describe, expect, it } from "vitest";
import { buildRemoteReadArgs, parseRemoteFileHosts } from "../src/discord/remote-files.js";

describe("remote files", () => {
  it("parses direct and multi-hop routes", () => {
    const hosts = parseRemoteFileHosts("Laptop=laptop; desktop=gateway>desktop;");
    expect(hosts.get("laptop")).toEqual(["laptop"]);
    expect(hosts.get("desktop")).toEqual(["gateway", "desktop"]);
    expect(() => parseRemoteFileHosts("x=-oProxyCommand=evil")).toThrow(/invalid entry/);
  });

  it("encodes Windows paths so no shell sees them", () => {
    const args = buildRemoteReadArgs(["gateway", "desktop"], "C:/a b/it's $x.png");
    expect(args.at(-2)).toBe("gateway");
    const command = args.at(-1)!;
    expect(command).not.toContain("a b");
    const encoded = command.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)![1]!;
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toContain("$p='C:/a b/it''s $x.png'");
  });

  it("quotes POSIX paths", () => {
    expect(buildRemoteReadArgs(["laptop"], "/tmp/it's.png").at(-1)).toContain(
      `base64 < '/tmp/it'\\''s.png'`,
    );
  });
});
