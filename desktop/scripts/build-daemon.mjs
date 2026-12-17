// Publishes the Windows PC program (../daemon) to build/daemon. Windows only (needs the .NET 8 SDK).
// Self-contained, so users do not have to install the .NET runtime.
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const project = path.join(desktop, "..", "daemon", "NineTalkDaemon");
const out = path.join(desktop, "build", "daemon");

if (process.platform !== "win32") {
  console.error("PC 프로그램(daemon)은 Windows에서만 빌드합니다. 맥에서는 build:web 과 npm start(가짜 데몬)를 쓰세요.");
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
execSync(`dotnet publish -c Release -r win-x64 --self-contained true -o "${out}"`, { cwd: project, stdio: "inherit" });
if (!existsSync(path.join(out, "NineTalkDaemon.exe"))) throw new Error(`NineTalkDaemon.exe not found in ${out}`);

// The name-reading model runs on onnxruntime.dll, which needs the Visual C++ runtime. Many PCs do not have it (or have
// an old one); the model then does not load and names are read with Windows OCR, which gets them wrong. So the runtime's
// DLLs go next to the exe, where Windows looks first (Microsoft's "app-local deployment").
for (const dll of runtimeDlls()) copyFileSync(dll, path.join(out, path.basename(dll)));

function runtimeDlls() {
  const vswhere = path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const found = existsSync(vswhere)
    ? execFileSync(vswhere, ["-products", "*", "-find", "VC\\Redist\\MSVC\\*\\x64\\Microsoft.VC*.CRT\\msvcp140.dll"], { encoding: "utf8" })
        .split(/\r?\n/)
        .filter(Boolean)
    : [];
  // Several versions can be installed side by side: the newest one (...\MSVC\14.44.35112\x64\...).
  const version = (file) => /MSVC\\([\d.]+)\\/.exec(file)?.[1] ?? "";
  const newest = found.sort((a, b) => version(b).localeCompare(version(a), "en", { numeric: true }))[0];
  if (!newest) throw new Error("Visual C++ 런타임(Microsoft.VC*.CRT)을 찾지 못했습니다. Visual Studio Build Tools 의 C++ 도구를 설치하세요.");
  const dir = path.dirname(newest);
  return readdirSync(dir).filter((file) => file.toLowerCase().endsWith(".dll")).map((file) => path.join(dir, file));
}

// Loads the model in the built program itself, and makes sure it runs on the runtime shipped with it.
const report = path.join(tmpdir(), `ocr-check-${process.pid}.json`);
execFileSync(path.join(out, "NineTalkDaemon.exe"), ["--ocr-check", report], { stdio: "inherit", timeout: 60_000 });
const check = JSON.parse(readFileSync(report, "utf8"));
rmSync(report, { force: true });
if (!check.loaded) throw new Error(`이름 인식 모델을 켜지 못했습니다: ${check.error}`);
if (check.runtime.length === 0 || check.runtime.some((file) => path.dirname(file).toLowerCase() !== out.toLowerCase())) {
  throw new Error(`이름 인식이 함께 넣은 Visual C++ 런타임을 쓰지 않습니다: ${check.runtime.join(", ") || "없음"}`);
}
console.log(`name-reading model loads with the bundled Visual C++ runtime (${check.runtime.map((file) => path.basename(file)).join(", ")})`);

console.log(`PC program published to ${out}`);
