#!/usr/bin/env node
/**
 * 生成 iOS 用的静态 npm registry 元数据（packument）。
 *
 * 为什么要有这个脚本：
 *   ① 之前手工用 node -e 拼 JSON，漏过 dist.integrity，iOS 全部装不上
 *   ② 后来又漏了 manifest 字段（dsh / dshGo），iOS 报
 *      ERR_OHOS_PLUGIN_PACKAGE: archive manifest differs from locked dsh
 *
 * 所以现在的做法是：**从 tarball 里解出 package.json，原样抄进 packument**。
 * 不手写字段列表——写死就一定会漏。iOS 会逐项比对包内 manifest 和 registry 元数据，
 * 少一个字段就拒绝安装。
 *
 * 另外：tarball 走版本目录 /v/<版本>/，不做「只保留最新一版」——
 * 否则新版一覆盖，装新版失败的用户连旧版都回不去。
 */
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"

const N = String.fromCharCode(10)
const ROOT = process.cwd()
const args = process.argv.slice(2)
function arg(name, dflt) {
  const i = args.indexOf("--" + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const BASE_URL = arg("base-url", "https://nana7mi0.github.io/dsh-purge-go").replace(/\/$/, "")
const PKG = "dsh-go-purge"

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

/** 从 tarball 里读出 package/package.json 的原文。 */
function readManifest(tgzPath) {
  const raw = execFileSync("tar", ["xzOf", tgzPath, "package/package.json"], {
    maxBuffer: 16 * 1024 * 1024,
  })
  return JSON.parse(raw.toString("utf8"))
}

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

if (!tgz.length) {
  console.error("没有找到 " + PKG + "-*.tgz")
  process.exit(1)
}

const latest = tgz[tgz.length - 1]
const versions = {}
const REQUIRED = ["dsh", "engines"]

console.log("找到 " + tgz.length + " 个 tarball，最新是 " + latest.version)
console.log()

for (const t of tgz) {
  const tgzPath = path.join(ROOT, t.file)
  const buf = fs.readFileSync(tgzPath)
  const shasum = crypto.createHash("sha1").update(buf).digest("hex")
  const integrity = "sha512-" + crypto.createHash("sha512").update(buf).digest("base64")

  // 关键：从包里读 manifest，原样抄。不手写字段。
  const manifest = readManifest(tgzPath)
  if (manifest.version !== t.version) {
    console.error("  ✗ " + t.file + " 包内版本是 " + manifest.version + "，文件名说是 " + t.version)
    process.exit(1)
  }

  // 版本目录：/v/<版本>/<文件>——永久地址，新增版本不会覆盖
  const dir = path.join(ROOT, "v", t.version)
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(tgzPath, path.join(dir, t.file))

  // 整份 manifest 抄过来，只把 dist 换成本地地址
  const entry = Object.assign({}, manifest, {
    dist: {
      tarball: BASE_URL + "/v/" + t.version + "/" + t.file,
      shasum,
      integrity,
    },
  })
  versions[t.version] = entry

  const missing = REQUIRED.filter((k) => entry[k] === undefined)
  const flag = missing.length ? "  ← 缺 " + missing.join(",") : ""
  console.log(
    "  " + t.version.padEnd(10) +
    Math.round(buf.length / 1024) + " KB  " +
    Object.keys(manifest).length + " 个字段" +
    flag
  )
}

const packument = {
  name: PKG,
  "dist-tags": { latest: latest.version },
  versions,
}
fs.writeFileSync(path.join(ROOT, PKG), JSON.stringify(packument, null, 2) + N)

console.log()
console.log("已写 " + PKG + "（" + Object.keys(versions).length + " 个版本，latest=" + latest.version + "）")
console.log("每个版本的字段数和包内 package.json 一致，dist 换成本地 tarball 地址")
