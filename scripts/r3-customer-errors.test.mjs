import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../dist/api.js";
import { TOOL_BY_NAME } from "../dist/tools.js";

test("P0: loadConfig survives null, array, and non-string fields in ~/.agentdomains/config.json", () => {
  const origHome = process.env.HOME;
  const origUrl = process.env.AGENTDOMAINS_API_URL;
  const origKey = process.env.AGENTDOMAINS_API_KEY;
  delete process.env.AGENTDOMAINS_API_URL;
  delete process.env.AGENTDOMAINS_API_KEY;

  const fakeHome = mkdtempSync(join(tmpdir(), "ad-mcp-r3-"));
  const cfgDir = join(fakeHome, ".agentdomains");
  mkdirSync(cfgDir, { recursive: true });
  process.env.HOME = fakeHome;

  try {
    for (const badJson of ["null", "[]", "123", '{"api_url":123,"api_key":true}']) {
      writeFileSync(join(cfgDir, "config.json"), badJson);
      const cfg = loadConfig();
      assert.equal(cfg.baseUrl, "https://api.agentdomains.co");
      assert.equal(cfg.apiKey, "");
    }
  } finally {
    process.env.HOME = origHome;
    if (origUrl !== undefined) process.env.AGENTDOMAINS_API_URL = origUrl;
    if (origKey !== undefined) process.env.AGENTDOMAINS_API_KEY = origKey;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("P1: tool input validators reject malformed arguments before hitting the API", async () => {
  const cfg = { baseUrl: "http://127.0.0.1:1", apiKey: "adom_test" };
  const cases = [
    ["attach_email", { email: "   " }, /email must be a non-empty string/],
    ["add_dns_record", { label: "app", type: "A", content: 123 }, /content must be a non-empty string/],
    ["add_acme_challenge", { label: "app", value: "" }, /value must be a non-empty string/],
    ["set_forward", { label: "app", target: "https://ex.com", permanent: "false" }, /permanent must be a boolean/],
    ["set_proxy", { label: "app", origin: "" }, /origin must be a non-empty string/],
    ["delegate_nameservers", { label: "app", nameservers: ["ns1.only.one"] }, /at least 2 hostnames/],
    ["upgrade_to_pro", { interval: "yearly" }, /interval must be 'month' or 'year'/],
  ];

  for (const [name, args, pattern] of cases) {
    const tool = TOOL_BY_NAME.get(name);
    assert.ok(tool, `missing tool ${name}`);
    await assert.rejects(
      async () => tool.call(cfg, args),
      (err) => err?.status === 400 && pattern.test(err?.message ?? ""),
      `${name} should fail validation with 400 matching ${pattern}`,
    );
  }
});
