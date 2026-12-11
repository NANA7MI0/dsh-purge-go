#!/usr/bin/env node
/**
 * 生成 iOS 用的静态 npm registry 元数据（packument）。
 *
 * 为什么要有这个脚本：之前是手工用 node -e 拼 JSON，漏过一次 dist.integrity，
 * 导致 0.8.4 起 iOS 全部装不上（ERR_OHOS_PLUGIN_PACKAGE: missing integrity）。
 * iOS 的插件管理器硬性要求 sha512，缺了就拒绝，没有开关可跳过。
 *
 * 两个要点：
 *   1. dist 里必须同时有 shasum（sha1）和 integrity（sha512-base64）
 *   2. tarball 走版本目录 /v/<版本>/xxx.tgz，不做「只保留最新一版」——
 *      否则新版一覆盖，装新版失败的用户连旧版都回不去
 *
 * 用法：
 *   node scripts/build-registry.mjs [--base-url URL]
 */
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"

const N = String.fromCharCode(10)
const ROOT = process.cwd()
const args = process.argv.slice(2)
function arg(name, dflt) {
  const i = args.indexOf("--" + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const BASE_URL = arg("base-url", "https://nana7mi0.github.io/dsh-purge-go").replace(/\/$/, "")
const PKG = "dsh-go-purge"

// 找出所有 tarball，按版本号排序
const tgz = fs
  .readdirSync(ROOT)
  .filter((f) => f.endsWith(".tgz") && f.startsWith(PKG + "-"))
  .map((f) => {
    const m = /^(.+)-(\d+\.\d+\.\d+(?:-[\w.]+)?)\.tgz$/.exec(f)
    return m && m[1] === PKG ? { file: f, version: m[2] } : null
  })
  .filter(Boolean)
  .sort((a, b) => compareVersion(a.version, b.version))

function compareVersion(a, b) {
  const pa = a.split(/[.-]/).map((x) => (isNaN(x) ? x : Number(x)))
  const pb = b.split(/[.-]/).map((x) => (isNaN(x) ? x : Number(x)))
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0
    if (x === y) continue
    if (typeof x === "number" && typeof y === "number") return x - y
    return String(x) < String(y) ? -1 : 1
  }
  return 0
}

if (!tgz.length) {
  console.error("没有找到 " + PKG + "-*.tgz")
  process.exit(1)
}

const latest = tgz[tgz.length - 1]
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
const versions = {}

console.log("找到 " + tgz.length + " 个 tarball，最新是 " + latest.version)

for (const t of tgz) {
  const buf = fs.readFileSync(path.join(ROOT, t.file))
  const shasum = crypto.createHash("sha1").update(buf).digest("hex")
  const integrity = "sha512-" + crypto.createHash("sha512").update(buf).digest("base64")

  // 版本目录：/v/<版本>/<文件>——永久地址，新增版本不会覆盖
  const dir = path.join(ROOT, "v", t.version)
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(path.join(ROOT, t.file), path.join(dir, t.file))

  versions[t.version] = {
    name: PKG,
    version: t.version,
    main: pkg.main || "index.js",
    engines: pkg.engines,
    dist: {
      tarball: BASE_URL + "/v/" + t.version + "/" + t.file,
      shasum,
      integrity,
    },
  }
  console.log("  " + t.version.padEnd(10) + " " + Math.round(buf.length / 1024) + " KB  sha512-" + integrity.slice(7, 19) + "…")
}

const packument = {
  name: PKG,
  "dist-tags": { latest: latest.version },
  versions,
}
fs.writeFileSync(path.join(ROOT, PKG), JSON.stringify(packument, null, 2) + N)

console.log()
console.log("已写 " + PKG + "（" + Object.keys(versions).length + " 个版本，latest=" + latest.version + "）")
console.log("tarball 都在 v/<版本>/ 下，不会互相覆盖")
