import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(import.meta.dirname, "..");
const electron = require("electron");

function prepareMacApp() {
  const electronVersion = require("electron/package.json").version;
  const cache = path.join(desktopDir, "node_modules", ".cache", `electron-${electronVersion}`);
  const appName = "Knowledge QA.app";
  const bundle = path.join(cache, appName);
  const relativeExecutable = "Contents/MacOS/Electron";
  if (!existsSync(bundle)) {
    mkdirSync(cache, { recursive: true });
    const staging = mkdtempSync(path.join(cache, "staging-"));
    const stagedBundle = path.join(staging, appName);
    try {
      const electronBundle = path.resolve(electron, "../../..");
      execFileSync("/usr/bin/ditto", [electronBundle, stagedBundle]);
      const plist = path.join(stagedBundle, "Contents", "Info.plist");
      const setString = (key, value) =>
        execFileSync("/usr/bin/plutil", ["-replace", key, "-string", value, plist]);
      setString("CFBundleIdentifier", "com.kqa.desktop.dev");
      setString("CFBundleName", "Knowledge QA");
      setString("CFBundleDisplayName", "Knowledge QA");
      execFileSync("/usr/bin/plutil", [
        "-insert",
        "CFBundleURLTypes",
        "-json",
        JSON.stringify([{ CFBundleURLName: "com.kqa.desktop.dev", CFBundleURLSchemes: ["kqa"] }]),
        plist,
      ]);

      // Provide a real app entry point so Launch Services can also start it without CLI arguments.
      const appDir = path.join(stagedBundle, "Contents", "Resources", "app");
      const { name, version } = JSON.parse(
        readFileSync(path.join(desktopDir, "package.json"), "utf8"),
      );
      mkdirSync(appDir);
      writeFileSync(
        path.join(appDir, "package.json"),
        JSON.stringify({ name, version, main: "main.cjs" }),
      );
      writeFileSync(
        path.join(appDir, "main.cjs"),
        `require(${JSON.stringify(path.join(desktopDir, "dist", "main", "index.js"))});\n`,
      );
      execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", stagedBundle], {
        stdio: "inherit",
      });
      try {
        renameSync(stagedBundle, bundle);
      } catch (error) {
        if (error.code !== "ENOTEMPTY" || !existsSync(bundle)) throw error;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  execFileSync(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", bundle],
  );
  return path.join(bundle, relativeExecutable);
}

const args = process.argv.slice(2);
const mac = process.platform === "darwin";
const child = spawn(mac ? prepareMacApp() : electron, mac ? args : [".", ...args], {
  cwd: desktopDir,
  stdio: "inherit",
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
