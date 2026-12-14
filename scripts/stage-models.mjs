// Downloads, once per machine, the big files the offline features need. Run by the
// Android CI (before the Gradle build) and by hand for the desktop:
//   node scripts/stage-models.mjs
//
//   models/rag/               bge-large-zh-v1.5 int8 + vocab.txt  — 世界书 RAG (server/rag.mjs)
//   android/app/src/main/sherpa-jni/arm64-v8a/*.so               — offline TTS (MainActivity, Tts.kt)
//   android/vendor/tts-payload/zh-huayan/                        — the piper voice, copied into the
//     APK's assets (nodejs-project/tts/…) by android/scripts/stage-node.mjs
//
// Everything lands in gitignored paths; nothing here is committed. Existing files with the
// expected size are kept, so re-running is cheap.
import { mkdir, writeFile, readFile, access, stat, copyFile, rm as rmFile, readdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// RPClient ships the exact int8 bge this feature was built against; pinned to a commit.
const RPCLIENT = '774056c42a3d64e374b68d48f5f7c13ffd5f4ec8'
const BGE_PARTS = ['00', '01', '02', '03'].map(part => `https://raw.githubusercontent.com/liyuanhu56/RPClient/${RPCLIENT}/app/src/main/assets/rag/bge-large-zh-v1.5-int8.onnx.${part}.part`)
const BGE_SIZE = 327363707
const VOCAB_URL = `https://raw.githubusercontent.com/liyuanhu56/RPClient/${RPCLIENT}/app/src/main/assets/rag/vocab.txt`
const SHERPA_VERSION = 'v1.10.30'
const SHERPA_ANDROID_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/sherpa-onnx-${SHERPA_VERSION}-android.tar.bz2`
const PIPER_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-zh_CN-huayan-medium.tar.bz2'

const ragDir = path.join(root, 'models', 'rag')
const sherpaDir = path.join(root, 'android', 'app', 'src', 'main', 'sherpa-jni', 'arm64-v8a')
const payloadDir = path.join(root, 'android', 'vendor', 'tts-payload', 'zh-huayan')

const exists = async p => { try { await access(p); return true } catch { return false } }
const sizeOf = async p => { try { return (await stat(p)).size } catch { return -1 } }

async function download(url, to) {
  await mkdir(path.dirname(to), { recursive: true })
  console.log(`[stage-models] ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`下载失败 ${res.status}: ${url}`)
  await writeFile(to, Buffer.from(await res.arrayBuffer()))
}

async function untarbz2(archive, into, strip = 0) {
  await mkdir(into, { recursive: true })
  execFileSync('tar', ['-xjf', archive, '-C', into, `--strip-components=${strip}`])
}

// ---- 1. RAG: bge-large-zh int8, merged from RPClient's split parts.
const bgePath = path.join(ragDir, 'bge-large-zh-v1.5-int8.onnx')
if (await sizeOf(bgePath) === BGE_SIZE) console.log('[stage-models] bge: 已有')
else {
  await mkdir(ragDir, { recursive: true })
  const parts = []
  for (const [i, url] of BGE_PARTS.entries()) {
    const part = path.join(ragDir, `.part${i}`)
    if (await sizeOf(part) <= 0) await download(url, part)
    parts.push(part)
  }
  const buffers = []
  for (const part of parts) buffers.push(await readFile(part))
  await writeFile(bgePath, Buffer.concat(buffers))
  for (const part of parts) await rmFile(part)
  const size = await sizeOf(bgePath)
  if (size !== BGE_SIZE) throw new Error(`bge 大小不对：${size}，应为 ${BGE_SIZE}`)
  console.log('[stage-models] bge: 就绪')
}
if (await sizeOf(path.join(ragDir, 'vocab.txt')) <= 0) await download(VOCAB_URL, path.join(ragDir, 'vocab.txt'))

// ---- 2. TTS: sherpa-onnx jniLibs (arm64) into the Android module.
if (!await exists(path.join(sherpaDir, 'libsherpa-onnx-jni.so'))) {
  const archive = path.join(root, 'android', 'vendor', `sherpa-${SHERPA_VERSION}.tar.bz2`)
  await download(SHERPA_ANDROID_URL, archive)
  await untarbz2(archive, path.join(root, 'android', 'vendor', `sherpa-${SHERPA_VERSION}`))
  const extracted = path.join(root, 'android', 'vendor', `sherpa-${SHERPA_VERSION}`, 'jniLibs', 'arm64-v8a')
  await mkdir(sherpaDir, { recursive: true })
  for (const name of ['libsherpa-onnx-jni.so', 'libonnxruntime.so']) {
    await copyFile(path.join(extracted, name), path.join(sherpaDir, name))
  }
  console.log('[stage-models] sherpa jniLibs: 就绪')
} else console.log('[stage-models] sherpa jniLibs: 已有')

// ---- 3. TTS: the piper voice, for stage-node.mjs to copy into the APK's assets.
if (!await exists(path.join(payloadDir, 'zh_CN-huayan-medium.onnx'))) {
  const archive = path.join(root, 'android', 'vendor', 'piper.tar.bz2')
  await download(PIPER_URL, archive)
  const tmp = path.join(root, 'android', 'vendor', 'piper-extracted')
  await untarbz2(archive, tmp)
  await mkdir(payloadDir, { recursive: true })
  const src = path.join(tmp, 'vits-piper-zh_CN-huayan-medium')
  await cpDir(src, payloadDir)
  console.log('[stage-models] piper 语音: 就绪')
} else console.log('[stage-models] piper 语音: 已有')

async function cpDir(from, to) {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name)
    const b = path.join(to, entry.name)
    if (entry.isDirectory()) await cpDir(a, b)
    else await copyFile(a, b)
  }
}

console.log('[stage-models] 完成')
