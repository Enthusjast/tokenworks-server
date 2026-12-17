import test from 'node:test'
import assert from 'node:assert/strict'
import { stripHtmlBlocks, stripHtmlTags } from '../src/host/strip-html.js'

const upstreamBlocks = html => html.replace(/<(script|style|head|title)[\s\S]*?<\/\1\s*>/gi, ' ')
const upstreamTags = html => html.replace(/<[^>]+>/g, ' ')
test('linear HTML stripping matches the upstream expressions', () => {
  const pieces = ['<', '>', '/', ' ', '\n', 'a', 'x', 'script', 'SCRIPT', 'style', 'title', 'head', '<script>', '</script>', '</script >', '</SCRIPT\t>', '<style', '</style>', '</title>', '<head>', '</head\n>', '<>', '<b>', 'İ']
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  for (let round = 0; round < 20000; round++) {
    const html = Array.from({ length: Math.floor(next() * 14) }, () => pieces[Math.floor(next() * pieces.length)]).join('')
    assert.equal(stripHtmlBlocks(html), upstreamBlocks(html), JSON.stringify(html))
    assert.equal(stripHtmlTags(html), upstreamTags(html), JSON.stringify(html))
  }
})

test('crafted unclosed tags no longer take quadratic time', () => {
  for (const unit of ['<script ', '<a', '<style <title ']) {
    const html = unit.repeat(400_000)
    const started = performance.now()
    stripHtmlTags(stripHtmlBlocks(html))
    assert.ok(performance.now() - started < 1_000, `${unit}: ${Math.round(performance.now() - started)} ms`)
  }
})
