// Runner only. The workflow copies this file into Daintree's electron/services/__tests__
// to exercise its real .dntr installer, replacements and invalid-manifest refusal.
import { readFileSync } from "node:fs";
import { appendFile, mkdtemp, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lt, valid } from "semver";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { extractPluginArchive, packPluginArchiveFromFiles } from "../PluginArchive.js";
import { PluginService } from "../PluginService.js";

// As in Daintree's PluginService.install tests, supply the desktop services
// normally provided by Electron. Daintree's Vitest setup puts userData under TMPDIR.
const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock("electron", async () => {
  const { default: pkg } = await import("../../../package.json");
  return {
    app: { getVersion: () => pkg.version, getPath: () => process.env.DAINTREE_USER_DATA },
    ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  };
});
vi.mock("../../store.js", () => ({ store }));
vi.mock("../../window/windowRef.js", () => ({
  getWindowRegistry: () => null,
  getProjectViewManager: () => null,
  getMainWindow: () => null,
}));
vi.mock("../../ipc/utils.js", () => ({ broadcastToRenderer: vi.fn() }));
vi.mock("../ProjectStore.js", () => ({ projectStore: { getCurrentProject: () => null } }));
vi.mock("../PluginMcpSupervisor.js", () => ({
  getPluginMcpSupervisor: () => ({ shutdown: async () => {}, removeStatesWhere: vi.fn() }),
}));
vi.mock("../plugin-mcp/instances.js", () => ({
  getPluginMcpConsentService: () => ({ revokeAllForPlugin: () => true }),
  getPluginMcpRateLimiter: () => ({ dropPlugin: vi.fn() }),
}));
vi.mock("../plugin-capability/instances.js", () => ({
  getPluginCapabilityConsentService: () => ({
    listGrantsForPlugin: () => [],
    revokeAllForPlugin: () => true,
  }),
}));

const root = process.env.CHECK_ROOT!;
const summary = join(root, "report", "summary.txt");
const readManifest = (file: string) => JSON.parse(readFileSync(file, "utf8"));

// Take the expected identity from the tagged source before packaging.
function release(label: string, ref: string, sha256: string) {
  const { name, version } = readManifest(join(root, label + ".json"));
  if (valid(ref)) expect(version).toBe(ref.replace(/^v/, ""));
  return { name, version, archive: join(root, label + ".dntr"), hash: sha256.toLowerCase() };
}

const current = release("current", process.env.PLUGIN_REF!, process.env.EXPECTED_SHA256!);
let plugins: string;
let service: PluginService;

beforeEach(async () => {
  plugins = join(await mkdtemp(join(root, "case-")), "plugins");
  service = new PluginService(plugins);
});

afterEach(() => {
  service.dispose();
  store.clear();
});

async function check(name: string, run: () => Promise<void>) {
  let result = "FAIL";
  try {
    await run();
    result = "PASS";
  } finally {
    await appendFile(summary, `${result} ${name}\n`);
  }
}

async function install(pkg: typeof current, kind: "install" | "update") {
  const pluginId = current.name;
  const result = await service.installPlugin(pkg.archive, {
    expected: { kind, pluginId, archiveHash: pkg.hash },
  });
  expect(result).toEqual({ status: "installed", pluginId });
  expect(readManifest(join(plugins, pluginId, "plugin.json"))).toMatchObject({
    name: pluginId,
    version: pkg.version,
  });
}

it("installs the new package into an empty root", async () => {
  await check("fresh", () => install(current, "install"));
});

if (process.env.PREVIOUS_REF) {
  it("upgrades and rolls back in the same directory", async () => {
    const previous = release("previous", process.env.PREVIOUS_REF!, process.env.PREVIOUS_SHA256!);
    await check("upgrade", async () => {
      expect(previous.name).toBe(current.name);
      expect(lt(previous.version, current.version)).toBe(true);
      await install(previous, "install");
      await install(current, "update");
    });
    await check("rollback", () => install(previous, "update"));
  });
}

it("refuses a package missing the required version field", async () => {
  await check("refuse-missing-version", async () => {
    const source = await mkdtemp(join(root, "fault-"));
    const files: string[] = [];
    await extractPluginArchive(current.archive, source, { onEntry: (name) => files.push(name) });
    const path = join(source, "plugin.json");
    const manifest = readManifest(path);
    expect(manifest.version).toBe(current.version);
    delete manifest.version;
    await writeFile(path, JSON.stringify(manifest));
    const invalid = join(root, "invalid.dntr");
    await packPluginArchiveFromFiles(source, invalid, files);

    expect(await service.installPlugin(invalid)).toMatchObject({
      status: "failed",
      errors: [{ code: "manifest_invalid", path: ["version"] }],
    });
    await expect(stat(join(plugins, current.name))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
