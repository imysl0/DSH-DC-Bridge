import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../webxdc/markdown.js'

const md = (text) => globalThis.PurpleMarkdown.render(text)

test('markdown renders paragraphs, inline emphasis and hard line breaks', () => {
  const html = md('第一段 **加粗**、*斜体*、~~删除~~、`inline`。\n第二行\n\n**第二段**')
  assert.match(html, /<p class="md-p">第一段 <strong>加粗<\/strong>、<em>斜体<\/em>、<del>删除<\/del>、<code class="md-code-inline">inline<\/code>。<br>第二行<\/p>/)
  assert.match(html, /<p class="md-p"><strong>第二段<\/strong><\/p>/)
})

test('markdown escapes raw HTML instead of allowing it through', () => {
  const html = md('<img src=x onerror=alert(1)> & <script>alert(1)</script>')
  assert.equal(html.includes('<img'), false)
  assert.equal(html.includes('<script'), false)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /&amp;/)
})

test('markdown renders safe links and refuses javascript: URLs', () => {
  const html = md('[文档](https://example.org/a?x=1&y=2) 和 <https://example.org/b> 和 https://example.org/c。\n\n[坏](javascript:alert(1))')
  assert.match(html, /<a class="md-link" href="https:\/\/example\.org\/a\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">文档<\/a>/)
  assert.match(html, /href="https:\/\/example\.org\/b"/)
  assert.match(html, /href="https:\/\/example\.org\/c"[^>]*>https:\/\/example\.org\/c<\/a>/)
  assert.equal(html.includes('javascript:'), false)
  assert.match(html, />坏<\/p>/)
})

test('markdown renders fenced and inline code without interpreting markup', () => {
  const html = md('看这个：\n\n```js\nconst x = a < b && c > d\n**not bold**\n```\n\n以及 `**not bold**`。')
  assert.match(html, /<pre class="md-pre"><code data-lang="js">const x = a &lt; b &amp;&amp; c &gt; d\n\*\*not bold\*\*<\/code><\/pre>/)
  assert.match(html, /<code class="md-code-inline">\*\*not bold\*\*<\/code>/)
  assert.equal(html.includes('<strong>not bold</strong>'), false)
})

test('markdown renders headings, rules, quotes, lists and tasks', () => {
  const html = md('# 标题\n\n> 引用\n> 第二行\n\n- 一\n- 二\n  - 子项\n\n1. 甲\n2. 乙\n\n- [x] 完成\n- [ ] 未完成\n\n---')
  assert.match(html, /<h1 class="md-h md-h1">标题<\/h1>/)
  assert.match(html, /<blockquote class="md-quote"><p class="md-p">引用<br>第二行<\/p><\/blockquote>/)
  assert.match(html, /<ul class="md-list"><li><p class="md-p">一<\/p><\/li><li><p class="md-p">二<\/p><ul class="md-list"><li><p class="md-p">子项<\/p><\/li><\/ul><\/li><\/ul>/)
  assert.match(html, /<ol class="md-list"><li><p class="md-p">甲<\/p><\/li><li><p class="md-p">乙<\/p><\/li><\/ol>/)
  assert.match(html, /<li class="md-task"><span class="md-check">☑<\/span>完成<\/li>/)
  assert.match(html, /<hr class="md-hr">/)
})

test('markdown renders tables with alignment', () => {
  const html = md('| 列 | 值 |\n| :--- | ---: |\n| **a** | `1|2` |\n| b | c |')
  assert.match(html, /<div class="md-table-wrap"><table class="md-table"><thead><tr><th style="text-align:left">列<\/th><th style="text-align:right">值<\/th><\/tr><\/thead>/)
  assert.match(html, /<td style="text-align:left"><strong>a<\/strong><\/td>/)
  assert.match(html, /<td style="text-align:right"><code class="md-code-inline">1\|2<\/code><\/td>/)
  assert.match(html, /<td style="text-align:left">b<\/td><td style="text-align:right">c<\/td>/)
})

test('markdown leaves obvious non-markdown text effectively untouched', () => {
  assert.equal(md(''), '')
  assert.equal(md('  \n'), '')
  assert.match(md('a_b_c and 2 * 3 = 6'), /a_b_c and 2 \* 3 = 6/)
})
