/**
 * A small, dependency-free Markdown renderer for the Purple Whale mini-app.
 * It renders the syntax chat answers actually use: headings, emphasis,
 * inline/fenced code, links, lists, quotes, rules and tables. All source
 * text is escaped; callers may insert the returned HTML as-is.
 */
(function (root) {
  'use strict'

  var ESCAPABLE = '\\`*_{}[]()#+-.!|>~'

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function safeUrl(value) {
    var url = String(value || '').trim()
    if (!url) return ''
    if (/^(?:https?:|mailto:)/i.test(url)) return url
    // A plain relative link or fragment stays inside the webxdc document.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return url
    return ''
  }

  function isBlockStart(lines, i) {
    var line = lines[i]
    return /^ {0,3}(?:`{3,}|~{3,}|#{1,6}[ \t]|>|(?:[-+*])[ \t]+|\d{1,9}[.)][ \t]+)/.test(line) ||
      /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line) ||
      (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableDelimiter(lines[i + 1]))
  }

  function rowCells(line) {
    var s = String(line).trim()
    if (s.charAt(0) === '|') s = s.slice(1)
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1)
    var cells = []
    var cell = ''
    for (var i = 0; i < s.length; i++) {
      if (s.charAt(i) === '`') {
        var ticks = 1
        while (s.charAt(i + ticks) === '`') ticks++
        var ticksRun = s.slice(i, i + ticks)
        var end = s.indexOf(ticksRun, i + ticks)
        if (end !== -1) {
          cell += s.slice(i, end + ticks)
          i = end + ticks - 1
          continue
        }
      }
      if (s.charAt(i) === '\\' && s.charAt(i + 1) === '|') { cell += '|'; i++; continue }
      if (s.charAt(i) === '|') { cells.push(cell.trim()); cell = ''; continue }
      cell += s.charAt(i)
    }
    cells.push(cell.trim())
    return cells
  }

  function isTableDelimiter(line) {
    var s = String(line).trim()
    if (s.indexOf('-') === -1 || s.indexOf('|') === -1) return false
    return /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/.test(s)
  }

  function alignOf(cell) {
    var s = String(cell).trim()
    if (/^:.*:$/.test(s)) return 'center'
    if (/^:/.test(s)) return 'left'
    if (/:$/.test(s)) return 'right'
    return ''
  }

  function parseList(lines, start) {
    var first = /^( *)([-+*]|\d{1,9}[.)])[ \t]+/.exec(lines[start])
    if (!first) return null
    var base = first[1].length
    var ordered = /\d/.test(first[2])
    var firstNumber = ordered ? parseInt(first[2], 10) : 1
    var items = []
    var i = start
    var listRe = /^( *)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/
    while (i < lines.length) {
      var m = listRe.exec(lines[i])
      if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break
      var item = [m[3]]
      i++
      while (i < lines.length) {
        var line = lines[i]
        if (/^\s*$/.test(line)) {
          var j = i + 1
          while (j < lines.length && /^\s*$/.test(lines[j])) j++
          if (j < lines.length) {
            var next = listRe.exec(lines[j])
            var indent = /^ */.exec(lines[j])[0].length
            if ((next && /^ */.exec(lines[j])[0].length === base) || indent > base) {
              item.push('')
              i++
              continue
            }
          }
          break
        }
        var nm = listRe.exec(line)
        var lineIndent = /^ */.exec(line)[0].length
        if (nm && nm[1].length === base) break
        if (lineIndent <= base && !nm) break
        // A nested item or a continuation keeps only its own relative indent.
        var trim = Math.min(lineIndent, base + 2)
        item.push(line.slice(trim))
        i++
      }
      items.push(item)
      if (i < lines.length) {
        var check = listRe.exec(lines[i])
        if (!check || check[1].length !== base || /\d/.test(check[2]) !== ordered) break
      }
    }
    var tag = ordered ? 'ol' : 'ul'
    var startAttr = ordered && firstNumber !== 1 ? ' start="' + firstNumber + '"' : ''
    var html = '<' + tag + ' class="md-list"' + startAttr + '>'
    for (var k = 0; k < items.length; k++) {
      var content = items[k].join('\n')
      var task = /^\[([ xX])\][ \t]+/.exec(content)
      if (task) {
        content = content.slice(task[0].length)
        var rest = content.split('\n')
        html += '<li class="md-task"><span class="md-check">' + (task[1].toLowerCase() === 'x' ? '☑' : '☐') + '</span>' +
          inline(rest.shift()) + (rest.length > 0 ? renderBlocks(rest) : '') + '</li>'
      } else {
        html += '<li>' + renderBlocks(content.split('\n')) + '</li>'
      }
    }
    html += '</' + tag + '>'
    return { html: html, next: i }
  }

  function renderBlocks(lines) {
    var out = []
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      if (/^\s*$/.test(line)) { i++; continue }
      var m

      // Fenced code block (``` or ~~~, at most three spaces of indent).
      if ((m = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line))) {
        var fence = m[1].charAt(0)
        var fenceLen = m[1].length
        var lang = m[2].trim().split(/\s+/u)[0] || ''
        i++
        var code = []
        while (i < lines.length) {
          var closing = lines[i].replace(/^ {0,3}/, '').replace(/[ \t]+$/, '')
          var same = closing.length >= fenceLen
          for (var c = 0; c < closing.length; c++) if (closing.charAt(c) !== fence) { same = false; break }
          if (same) break
          code.push(lines[i])
          i++
        }
        if (i < lines.length) i++
        out.push('<pre class="md-pre"><code' + (lang ? ' data-lang="' + escapeHtml(lang) + '"' : '') + '>' + escapeHtml(code.join('\n')) + '</code></pre>')
        continue
      }

      // ATX heading.
      if ((m = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line))) {
        var level = m[1].length
        out.push('<h' + level + ' class="md-h md-h' + level + '">' + inline(m[2]) + '</h' + level + '>')
        i++
        continue
      }

      // Thematic break.
      if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
        out.push('<hr class="md-hr">')
        i++
        continue
      }

      // Block quote; recurse so quotes can contain paragraphs and lists.
      if (/^ {0,3}>/.test(line)) {
        var quoted = []
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
          quoted.push(lines[i].replace(/^ {0,3}> ?/, ''))
          i++
        }
        out.push('<blockquote class="md-quote">' + renderBlocks(quoted) + '</blockquote>')
        continue
      }

      // GFM-style table: header row, delimiter row, then body rows.
      if (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableDelimiter(lines[i + 1])) {
        var heads = rowCells(line)
        var aligns = rowCells(lines[i + 1]).map(alignOf)
        i += 2
        var rows = []
        while (i < lines.length && lines[i].trim() !== '' && lines[i].indexOf('|') !== -1 && !/^ {0,3}>/.test(lines[i])) {
          rows.push(rowCells(lines[i]))
          i++
        }
        var table = '<div class="md-table-wrap"><table class="md-table"><thead><tr>'
        for (var h = 0; h < heads.length; h++) {
          table += '<th' + (aligns[h] ? ' style="text-align:' + aligns[h] + '"' : '') + '>' + inline(heads[h]) + '</th>'
        }
        table += '</tr></thead><tbody>'
        for (var r = 0; r < rows.length; r++) {
          table += '<tr>'
          for (var cell = 0; cell < heads.length; cell++) {
            table += '<td' + (aligns[cell] ? ' style="text-align:' + aligns[cell] + '"' : '') + '>' + inline(rows[r][cell] === undefined ? '' : rows[r][cell]) + '</td>'
          }
          table += '</tr>'
        }
        table += '</tbody></table></div>'
        out.push(table)
        continue
      }

      // Unordered and ordered lists.
      if (/^ *([-+*]|\d{1,9}[.)])[ \t]+/.test(line)) {
        var list = parseList(lines, i)
        if (list) { out.push(list.html); i = list.next; continue }
      }

      // Paragraph: plain lines run together until a blank or another block.
      var para = [line]
      i++
      while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines, i)) {
        para.push(lines[i])
        i++
      }
      out.push('<p class="md-p">' + inline(para.join('\n')) + '</p>')
    }
    return out.join('')
  }

  function inline(src) {
    var tokens = []
    function stash(html) {
      tokens.push(html)
      return '\uE000' + (tokens.length - 1) + '\uE001'
    }
    var out = ''
    var i = 0
    while (i < src.length) {
      var ch = src.charAt(i)

      if (ch === '\\' && i + 1 < src.length && ESCAPABLE.indexOf(src.charAt(i + 1)) !== -1) {
        out += escapeHtml(src.charAt(i + 1))
        i += 2
        continue
      }

      if (ch === '`') {
        var n = 1
        while (src.charAt(i + n) === '`') n++
        var run = src.slice(i, i + n)
        var close = src.indexOf(run, i + n)
        if (close !== -1) {
          var code = src.slice(i + n, close).replace(/\n/g, ' ')
          if (code.length > 1 && code.charAt(0) === ' ' && code.charAt(code.length - 1) === ' ') code = code.slice(1, -1)
          out += stash('<code class="md-code-inline">' + escapeHtml(code) + '</code>')
          i = close + n
          continue
        }
        out += run
        i += n
        continue
      }

      if (ch === '[') {
        var labelEnd = src.indexOf(']', i + 1)
        if (labelEnd !== -1 && src.charAt(labelEnd + 1) === '(') {
          var p = labelEnd + 2
          while (p < src.length && /\s/.test(src.charAt(p))) p++
          var angle = src.charAt(p) === '<'
          if (angle) p++
          var urlStart = p
          if (angle) {
            p = src.indexOf('>', p)
          } else {
            var depth = 1
            while (p < src.length) {
              var pc = src.charAt(p)
              if (pc === '\\') { p += 2; continue }
              if (pc === '(') depth++
              else if (pc === ')') { depth--; if (depth === 0) break }
              p++
            }
          }
          if (p !== -1 && p < src.length) {
            var rawTarget = src.slice(urlStart, p).trim()
            var q = p + (angle ? 1 : 0)
            while (q < src.length && src.charAt(q) !== ')') q++
            if (q < src.length) {
              var url = safeUrl(rawTarget)
              var label = inline(src.slice(i + 1, labelEnd))
              out += stash(url ? '<a class="md-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>' : label)
              i = q + 1
              continue
            }
          }
        }
      }

      if (ch === '<') {
        var gt = src.indexOf('>', i + 1)
        if (gt !== -1) {
          var inside = src.slice(i + 1, gt)
          if (/^(?:https?:\/\/|mailto:)[^\s<>]+$/i.test(inside)) {
            var href = safeUrl(inside)
            out += stash('<a class="md-link" href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(inside.replace(/^mailto:/i, '')) + '</a>')
            i = gt + 1
            continue
          }
        }
        out += '&lt;'
        i++
        continue
      }

      if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(src.slice(i, i + 8)) &&
          (i === 0 || !/[A-Za-z0-9]/u.test(src.charAt(i - 1)))) {
        var tail = src.slice(i).match(/^https?:\/\/[^\s<>]+/i)
        if (tail) {
          var link = tail[0]
          while (/[.,;:!?。，；：！？、]$/.test(link)) link = link.slice(0, -1)
          while (link.charAt(link.length - 1) === ')' && (link.match(/\(/g) || []).length < (link.match(/\)/g) || []).length) link = link.slice(0, -1)
          if (link.length > 8) {
            out += stash('<a class="md-link" href="' + escapeHtml(link) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(link) + '</a>')
            i += link.length
            continue
          }
        }
      }

      out += escapeHtml(ch)
      i++
    }

    // Emphasis. Tokens are opaque private-use placeholders, so markup cannot
    // be opened inside a code span or a link target by accident.
    out = out
      .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/___(?=\S)([\s\S]*?\S)___/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/(^|[^\w])\*(?=\S)([^*\n]*?\S)\*(?=$|[^\w])/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?=$|[^\w])/g, '$1<em>$2</em>')
      .replace(/\n/g, '<br>')
    return out.replace(/\uE000(\d+)\uE001/g, function (_all, index) { return tokens[Number(index)] })
  }

  function renderMarkdown(source) {
    var text = String(source == null ? '' : source).replace(/\r\n?/g, '\n')
    if (text.trim() === '') return ''
    return renderBlocks(text.split('\n'))
  }

  root.PurpleMarkdown = { render: renderMarkdown }
})(typeof globalThis !== 'undefined' ? globalThis : this)
