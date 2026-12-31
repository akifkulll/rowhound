// Puts this platform's Solo native addon from the Solo GitHub release beside
// the @solo/native loader in node_modules, as Solo's README describes under
// "Using a release instead of a checkout". `bun install` runs it after every
// install, because a reinstall replaces node_modules/@solo/native.
//
//   bun scripts/fetch-solo-native.ts           automation addon (development, tests)
//   bun scripts/fetch-solo-native.ts --lean    lean addon (release packaging)

import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

const SOLO_VERSION = "0.8.0"
const RELEASE = `https://github.com/octacity-org/solo/releases/download/v${SOLO_VERSION}`

// SHA-256 digests from the v0.8.0 release assets.
const DIGESTS: Record<string, string> = {
  "solo-native.darwin-arm64.node": "7cb382b272ded44640c24fde857739f33a2fe564b2b700f9621545f66ad46600",
  "solo-native.darwin-x64.node": "8f78ad1b50f5d2f4a2cbceb5d34f15fc7b7ed3156831e924dc66576a9d3aa729",
  "solo-native.linux-arm64-gnu.node": "588970974f61601a24419b4e1955d50c69cc920382272affd86933df03a98cd7",
  "solo-native.linux-x64-gnu.node": "9482035f461e2b26e308e8fcfefff9fc3c4834ebbe9b9b845cfae902ebf1d30b",
  "solo-native.win32-arm64-msvc.node": "dc1ab0c27960ec556518f8c51d2c8cbc7993d7fdf78d9dc1a97385bf1bc8b69e",
  "solo-native.win32-x64-msvc.node": "cf28aa65ac226fe10b8ae9c4d5d0d54641a017f3730bbaf0e5042ef106344523",
  "solo-native-automation.darwin-arm64.node": "f37bdc8b025c01fcc5c247dd2add426328d37e6d264992495dc83b0a3f298d53",
  "solo-native-automation.darwin-x64.node": "aeb6980830013ae2169fde0718695557e7c14c4cd94fd2547c52d17f2dee4ce6",
  "solo-native-automation.linux-arm64-gnu.node": "9a551339b1aca694627f1f37370e2f6070304a804ae809f9b53622f1da471438",
  "solo-native-automation.linux-x64-gnu.node": "544382044f98dfbbcb4de6275cb94c125dbd974f2fd087ef56a1df27944c4e71",
  "solo-native-automation.win32-arm64-msvc.node": "d371e530ad9c7ee206de7ee55b57c147fede46bd199f7494d6115d703e15c2ad",
  "solo-native-automation.win32-x64-msvc.node": "ff5a4f6059b054f1208d7837a729acd9e17760b2d4f014b5d57ea4e7893a5ba9",
  "solo-context-menu.darwin-arm64": "d2ba3b33fa7e17697797a3fb39222159e9bc5c6a57c672b1fbabae8e58683f69",
  "solo-context-menu.darwin-x64": "d10554fd39a79eda605d96d56ad7124282e7e2cfd2a4030a5b28586eae2321fe",
}

// Node's platform and arch, as named in the release assets.
const TARGETS: Record<string, string> = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-arm64": "linux-arm64-gnu",
  "linux-x64": "linux-x64-gnu",
  "win32-arm64": "win32-arm64-msvc",
  "win32-x64": "win32-x64-msvc",
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

async function fetchAsset(asset: string, dest: string) {
  const digest = DIGESTS[asset]
  if (existsSync(dest) && sha256(readFileSync(dest)) === digest) {
    console.log(`${dest} is up to date`)
    return
  }
  console.log(`Downloading ${asset} from Solo v${SOLO_VERSION}...`)
  const response = await fetch(`${RELEASE}/${asset}`)
  if (!response.ok) throw new Error(`${asset}: HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const actual = sha256(bytes)
  if (actual !== digest) throw new Error(`${asset}: SHA-256 ${actual}, expected ${digest}`)
  writeFileSync(dest, bytes)
}

const target = TARGETS[`${process.platform}-${process.arch}`]
if (!target) throw new Error(`Solo has no native addon for ${process.platform}-${process.arch}`)

// Find the loader the same way @solo/solid's Vite plugin does: through
// @solo/solid's own dependency on @solo/native.
const appRequire = createRequire(join(import.meta.dir, "../packages/app/package.json"))
const soloSolid = dirname(dirname(appRequire.resolve("@solo/solid")))
const nativeDir = dirname(createRequire(join(soloSolid, "package.json")).resolve("@solo/native/package.json"))

const flavour = process.argv.includes("--lean") ? "solo-native" : "solo-native-automation"
await fetchAsset(`${flavour}.${target}.node`, join(nativeDir, `solo-native.${target}.node`))

if (process.platform === "darwin") {
  const helper = `solo-context-menu.${target}`
  const dest = join(nativeDir, helper)
  await fetchAsset(helper, dest)
  chmodSync(dest, 0o755)
}
