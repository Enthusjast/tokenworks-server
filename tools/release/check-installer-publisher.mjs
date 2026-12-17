#!/usr/bin/env node
// 用客户端自己的校验核对一个 Windows 安装包：它的 Authenticode 签名必须是
// edition/publisher/desktop-updates.json 里 windowsPublisher 指定的发布者。
// 正式构建签完名后调用（ci/build-desktop-release.ps1）：这里通不过的安装包，已发布的客户端也不会安装。
//   node tools/release/check-installer-publisher.mjs <安装包.exe>
import {readFileSync} from 'node:fs'
import {verifyAuthenticodePublisher, windowsPublisher} from '../../edition/shared/authenticode.mjs'

const [path] = process.argv.slice(2)
if (!path) { console.error('用法：check-installer-publisher.mjs <安装包.exe>'); process.exit(2) }
const config = JSON.parse(readFileSync(new URL('../../edition/publisher/desktop-updates.json', import.meta.url), 'utf8'))
const publisher = windowsPublisher(config.windowsPublisher)
if (!publisher) { console.error('desktop-updates.json 没有 windowsPublisher'); process.exit(1) }
try {
  const result = await verifyAuthenticodePublisher(path, publisher)
  console.log(`发布者签名有效：${result.organization}（${result.serialNumber}，${result.digest}）`)
  // 审计 2026-12-12 L-2：客户端要求证书的扩展密钥用法含代码签名，不含或没声明的在上一步就校验失败。
  console.log('证书用途：扩展密钥用法含代码签名')
} catch (error) {
  console.error(`发布者签名校验失败：${error.code ?? error.message}`)
  process.exit(1)
}
