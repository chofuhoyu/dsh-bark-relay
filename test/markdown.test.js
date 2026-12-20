import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown, safeLinkUrl } from '../public/relay/assets/markdown.js'

test('emphasis wraps inline code, links, strikethrough and nested emphasis', () => {
  assert.equal(renderMarkdown('**唯一账号 `chofu`**').trim(), '<p><strong>唯一账号 <code>chofu</code></strong></p>')
  assert.match(renderMarkdown('**看 [文档](https://example.com/docs)**'),
    /<strong>看 <a href="https:\/\/example\.com\/docs"[^>]*>文档<\/a><\/strong>/)
  assert.equal(renderMarkdown('**重点 *斜体* ~~删除~~**').trim(),
    '<p><strong>重点 <em>斜体</em> <del>删除</del></strong></p>')
  assert.equal(renderMarkdown('***同时***').trim(), '<p><em><strong>同时</strong></em></p>')
  assert.equal(renderMarkdown('__粗体__ 和 _斜体_').trim(), '<p><strong>粗体</strong> 和 <em>斜体</em></p>')
})

test('bold adjacent to CJK punctuation still closes before the next phrase', () => {
  assert.equal(renderMarkdown('**注意：**这是重点').trim(), '<p><strong>注意：</strong>这是重点</p>')
  assert.equal(renderMarkdown('**“引号”**后面').trim(), '<p><strong>“引号”</strong>后面</p>')
  assert.equal(renderMarkdown('这是**「引用」**后面').trim(), '<p>这是<strong>「引用」</strong>后面</p>')
  assert.equal(renderMarkdown('**加粗。**下一句').trim(), '<p><strong>加粗。</strong>下一句</p>')
})

test('ordinary text and escaped markup stay literal', () => {
  assert.equal(renderMarkdown('snake_case_name').trim(), '<p>snake_case_name</p>')
  assert.equal(renderMarkdown('2 * 3 * 4').trim(), '<p>2 * 3 * 4</p>')
  assert.equal(renderMarkdown('\\*\\*不是粗体\\*\\*').trim(), '<p>**不是粗体**</p>')
})

test('GFM tables render alignment and inline markup inside cells', () => {
  const html = renderMarkdown([
    '| 项目 | 结果 | 备注 |',
    '| :--- | :---: | ---: |',
    '| **粗体** | `code` | [链接](https://example.com) |',
    '| a | b | c |',
  ].join('\n'))
  assert.match(html, /<div class="md-table-wrap" role="region" aria-label="表格，可横向滚动" tabindex="0">/)
  assert.match(html, /<th align="left">项目<\/th>/)
  assert.match(html, /<th align="center">结果<\/th>/)
  assert.match(html, /<th align="right">备注<\/th>/)
  assert.match(html, /<td align="left"><strong>粗体<\/strong><\/td>/)
  assert.match(html, /<td align="center"><code>code<\/code><\/td>/)
  assert.match(html, /<td align="right"><a href="https:\/\/example\.com\/"[^>]*>链接<\/a><\/td>/)
  assert.match(html, /<td align="left">a<\/td>/)
  assert.match(html, /<\/table>\s*<\/div>/)
})

test('tables accept escaped pipes, start after text, and reject malformed headers', () => {
  const pipes = renderMarkdown('| 列 |\n| --- |\n| a \\| b |\n| `a\\|b` |')
  assert.match(pipes, /<td>a \| b<\/td>/)
  assert.match(pipes, /<td><code>a\|b<\/code><\/td>/)

  const afterText = renderMarkdown('上文\n| a | b |\n| --- | --- |\n| 1 | 2 |')
  assert.match(afterText, /<p>上文<\/p>/)
  assert.match(afterText, /<table>/)

  const malformed = renderMarkdown('| a | b |\n| --- |\n| 1 | 2 |')
  assert.doesNotMatch(malformed, /<table>/)
})

test('raw HTML is escaped everywhere, including table cells', () => {
  assert.doesNotMatch(renderMarkdown('<script>alert(1)</script>'), /<script>/)
  assert.match(renderMarkdown('a <b>inline</b> text'), /&lt;b&gt;inline&lt;\/b&gt;/)
  const cell = renderMarkdown('| a |\n| --- |\n| <img src=x onerror=alert(1)> |')
  assert.doesNotMatch(cell, /<img/)
  assert.match(cell, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

test('links and image references only accept http and https URLs', () => {
  const html = renderMarkdown('[坏](javascript:alert(1)) [数据](data:text/html,x) [好](https://example.com/a_(b))')
  assert.doesNotMatch(html, /javascript:|data:/)
  assert.match(html, /<a href="https:\/\/example\.com\/a_\(b\)"[^>]*>好<\/a>/)
  assert.match(html, /<p>坏 数据 /)
  assert.equal(renderMarkdown('![图](https://example.com/image.png)').trim(),
    '<p><a class="md-image-link" href="https://example.com/image.png" target="_blank" rel="noopener noreferrer nofollow">图</a></p>')
  assert.equal(safeLinkUrl(' https://example.com '), 'https://example.com/')
  assert.equal(safeLinkUrl('ftp://example.com/file'), '')
})

test('code blocks keep their language label and escaping', () => {
  assert.equal(renderMarkdown('```js\nconst x = "<b>"\n```').trim(),
    '<div class="md-code-block"><span class="md-code-lang">js</span><pre class="md-code"><code>const x = &quot;&lt;b&gt;&quot;</code></pre></div>')
  assert.equal(renderMarkdown('```\na & b\n```').trim(),
    '<div class="md-code-block"><pre class="md-code"><code>a &amp; b</code></pre></div>')
})

test('existing block and GFM inline forms keep rendering', () => {
  assert.match(renderMarkdown('## 标题'), /<h2>标题<\/h2>/)
  assert.match(renderMarkdown('- a\n- b'), /<ul>\s*<li>a<\/li>\s*<li>b<\/li>\s*<\/ul>/)
  assert.match(renderMarkdown('1. one\n2. two'), /<ol>[\s\S]*<li>one<\/li>[\s\S]*<li>two<\/li>/)
  assert.match(renderMarkdown('> 引用'), /<blockquote>[\s\S]*引用[\s\S]*<\/blockquote>/)
  assert.match(renderMarkdown('---'), /<hr>/)
  assert.match(renderMarkdown('- outer\n  - inner'), /<li>outer<ul>[\s\S]*<li>inner<\/li>/)
  assert.match(renderMarkdown('- [x] done\n- [ ] todo'), /<input checked="" disabled="" type="checkbox"> done/)
  assert.equal(renderMarkdown('第一行\n第二行').trim(), '<p>第一行<br>第二行</p>')
})
