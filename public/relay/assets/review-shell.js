/**
 * Lossless shell tokenization and wrapping for the relay review card.
 * Mirrors dsh-auto-review-feedback's client shell layout; update both sides
 * together when the wrapping rules change.
 */
const CONNECTORS = /* @__PURE__ */ new Set(["&&", "||", "|", "|&", ";", "&"]);
const OPERATORS = ["<<<", "<<-", "&>>", "&&", "||", "|&", ";;", ">>", "<<", "<>", ">&", "<&", ">|", "&>", ";", "|", "&", "<", ">", "(", ")"];
function isInlineWhitespace(char) {
  return char === " " || char === "	";
}
function splitPhysicalLines(command) {
  const lines = [];
  const pattern = /\r\n|\n|\r/g;
  let cursor = 0;
  let index = 0;
  for (; ; ) {
    pattern.lastIndex = cursor;
    const match = pattern.exec(command);
    const end = match === null ? command.length : match.index;
    lines.push({ index, text: command.slice(cursor, end), start: cursor, end });
    index += 1;
    if (match === null) break;
    cursor = match.index + match[0].length;
  }
  return lines;
}
function readQuoted(text, start, quote) {
  let index = start + 1;
  while (index < text.length) {
    const char = text.charAt(index);
    if (quote === '"' && char === "\\") {
      index += Math.min(2, text.length - index);
      continue;
    }
    index += 1;
    if (char === quote) return { end: index, closed: true };
  }
  return { end: text.length, closed: false };
}
function unquoteDelimiter(raw) {
  let value = raw;
  if (value.length >= 2) {
    const first = value.charAt(0);
    const last = value.charAt(value.length - 1);
    if ((first === "'" || first === '"') && last === first) value = value.slice(1, -1);
  }
  return value.replace(/\\(.)/gs, "$1");
}
function tokenizeShell(command) {
  const state = { quote: "none", heredocs: [] };
  const result = [];
  for (const physical of splitPhysicalLines(command)) {
    const text = physical.text;
    const tokens = [];
    if (state.heredocs.length > 0) {
      const current = state.heredocs[0];
      const check = current.stripTabs ? text.replace(/^\t+/u, "") : text;
      if (check === current.delimiter) {
        state.heredocs.shift();
        tokens.push({ start: 0, end: text.length, kind: "string" });
        result.push({ ...physical, tokens, kind: "heredoc-delimiter" });
      } else {
        tokens.push({ start: 0, end: text.length, kind: "heredoc" });
        result.push({ ...physical, tokens, kind: "heredoc" });
      }
      continue;
    }
    const push = (start, end, kind) => {
      if (end > start) tokens.push({ start, end, kind });
    };
    let index = 0;
    while (index < text.length) {
      if (state.quote !== "none") {
        const end2 = readQuoted(text, index - 1, state.quote === "single" ? "'" : '"');
        const start = index;
        index = end2.end;
        const closes = end2.closed;
        push(start, index, "string");
        if (closes) state.quote = "none";
        continue;
      }
      const char = text.charAt(index);
      if (isInlineWhitespace(char)) {
        let end2 = index + 1;
        while (end2 < text.length && isInlineWhitespace(text.charAt(end2))) end2 += 1;
        push(index, end2, "whitespace");
        index = end2;
        continue;
      }
      const previousChar = index === 0 ? " " : text.charAt(index - 1);
      const commentStart = index === 0 || isInlineWhitespace(previousChar) || ";|&()<>".includes(previousChar);
      if (char === "#" && commentStart) {
        push(index, text.length, "comment");
        index = text.length;
        continue;
      }
      if (char === "'" || char === '"') {
        const start = index;
        const quote = char === "'" ? "single" : "double";
        const quoteChar = char === "'" ? "'" : '"';
        const scanned = readQuoted(text, index, quoteChar);
        index = scanned.end;
        push(start, index, "string");
        if (!scanned.closed) state.quote = quote;
        continue;
      }
      if (char === "\\") {
        const start = index;
        index += Math.min(2, text.length - index);
        push(start, index, "operator");
        continue;
      }
      let operator;
      for (const candidate of OPERATORS) {
        if (text.startsWith(candidate, index)) {
          operator = candidate;
          break;
        }
      }
      if (operator !== void 0) {
        push(index, index + operator.length, "operator");
        index += operator.length;
        if (operator === "<<" || operator === "<<-") {
          let delimiterStart = index;
          while (delimiterStart < text.length && isInlineWhitespace(text.charAt(delimiterStart))) delimiterStart += 1;
          if (delimiterStart > index) {
            push(index, delimiterStart, "whitespace");
            index = delimiterStart;
          }
          let delimiterEnd = index;
          while (delimiterEnd < text.length && !isInlineWhitespace(text.charAt(delimiterEnd))) {
            const delimiterChar = text.charAt(delimiterEnd);
            if (delimiterChar === "'" || delimiterChar === '"') {
              const scanned = readQuoted(text, delimiterEnd, delimiterChar);
              delimiterEnd = scanned.end;
            } else if (delimiterChar === "\\") {
              delimiterEnd += Math.min(2, text.length - delimiterEnd);
            } else {
              delimiterEnd += 1;
            }
          }
          if (delimiterEnd > index) {
            const raw = text.slice(index, delimiterEnd);
            push(index, delimiterEnd, "string");
            const delimiter = unquoteDelimiter(raw);
            if (delimiter !== "") state.heredocs.push({ delimiter, stripTabs: operator === "<<-" });
            index = delimiterEnd;
          }
        }
        continue;
      }
      if (char === "$" && index + 1 < text.length) {
        const next = text.charAt(index + 1);
        if (next === "{") {
          const start = index;
          const close = text.indexOf("}", index + 2);
          index = close < 0 ? text.length : close + 1;
          push(start, index, "variable");
          continue;
        }
        if (/[A-Za-z_]/u.test(next)) {
          const start = index;
          let end2 = index + 2;
          while (end2 < text.length && /[A-Za-z0-9_]/u.test(text.charAt(end2))) end2 += 1;
          index = end2;
          push(start, index, "variable");
          continue;
        }
      }
      let end = index + 1;
      while (end < text.length) {
        const current = text.charAt(end);
        if (isInlineWhitespace(current) || current === "'" || current === '"' || current === "\\" || current === "$" || current === "(" || current === ")") break;
        if (OPERATORS.some((candidate) => text.startsWith(candidate, end))) break;
        end += 1;
      }
      push(index, end, "word");
      index = end;
    }
    result.push({ ...physical, tokens: classifyTokens(text, tokens), kind: "code" });
  }
  return result;
}
function classifyTokens(text, tokens) {
  let atCommandStart = true;
  return tokens.map((token) => {
    if (token.kind === "whitespace" || token.kind === "comment") return token;
    if (token.kind === "operator") {
      const value = text.slice(token.start, token.end);
      if (value === "&&" || value === "||" || value === "|" || value === "|&" || value === ";" || value === "&" || value === "(") {
        atCommandStart = true;
      }
      return token;
    }
    if (token.kind === "string" || token.kind === "variable") {
      if (atCommandStart) atCommandStart = false;
      return token;
    }
    if (token.kind === "word") {
      const value = text.slice(token.start, token.end);
      let kind = "plain";
      if (value.startsWith("-")) kind = "option";
      else if (atCommandStart) kind = "command";
      if (kind === "command") atCommandStart = false;
      return { ...token, kind };
    }
    return token;
  });
}
function isConnector(value) {
  return CONNECTORS.has(value);
}
function isConnectorToken(text, token) {
  if (token.kind !== "operator") return false;
  const value = text.slice(token.start, token.end);
  return isConnector(value) || value === "\\";
}
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(void 0, { granularity: "grapheme" }) : void 0;
function graphemeRanges(text) {
  const ranges = [];
  if (segmenter !== void 0) {
    for (const segment of segmenter.segment(text)) ranges.push({ start: segment.index, end: segment.index + segment.segment.length });
    return ranges;
  }
  let offset = 0;
  for (const character of Array.from(text)) {
    ranges.push({ start: offset, end: offset + character.length });
    offset += character.length;
  }
  return ranges;
}
function splitRange(graphemes, text, start, end, maxWidth, measure) {
  const rows = [];
  let rowStart = -1;
  let rowEnd = -1;
  let width = 0;
  for (const grapheme of graphemes) {
    if (grapheme.end <= start || grapheme.start >= end) continue;
    const clippedStart = Math.max(start, grapheme.start);
    const clippedEnd = Math.min(end, grapheme.end);
    if (clippedEnd <= clippedStart) continue;
    const piece = text.slice(clippedStart, clippedEnd);
    const pieceWidth = measure(piece);
    if (rowStart >= 0 && width + pieceWidth > maxWidth + 0.01) {
      rows.push({ start: rowStart, end: rowEnd });
      rowStart = -1;
      width = 0;
    }
    if (rowStart < 0) rowStart = clippedStart;
    rowEnd = clippedEnd;
    width += pieceWidth;
  }
  if (rowStart >= 0) rows.push({ start: rowStart, end: rowEnd });
  return rows.length > 0 ? rows : [{ start, end }];
}
const CONTINUATION_INDENT = 2;
function firstNonWhitespace(tokens) {
  return tokens.find((token) => token.kind !== "whitespace");
}
function buildUnits(text, tokens) {
  const units = [];
  let current = [];
  let hasNonWhitespace = false;
  let previousNonWhitespace = null;
  let whitespaceSince = false;
  const flush = () => {
    if (current.length === 0) return;
    const first = current[0];
    const last = current[current.length - 1];
    units.push({
      start: first.start,
      end: last.end,
      tokens: current,
      option: firstNonWhitespace(current)?.kind === "option"
    });
    current = [];
    hasNonWhitespace = false;
    previousNonWhitespace = null;
    whitespaceSince = false;
  };
  for (const token of tokens) {
    if (token.kind === "whitespace") {
      current.push(token);
      whitespaceSince = true;
      continue;
    }
    const connector = isConnectorToken(text, token);
    const breakBefore = hasNonWhitespace && !connector && (previousNonWhitespace !== null && isConnectorToken(text, previousNonWhitespace) || whitespaceSince);
    if (breakBefore) flush();
    current.push(token);
    hasNonWhitespace = true;
    previousNonWhitespace = token;
    whitespaceSince = false;
  }
  flush();
  return units;
}
function isValueUnit(text, unit) {
  const first = firstNonWhitespace(unit.tokens);
  if (first === void 0) return false;
  if (first.kind === "option" || first.kind === "operator") return false;
  return !isConnectorToken(text, first);
}
function buildGroups(text, units, splitLimit, measure) {
  const groups = [];
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    if (!unit.option) {
      groups.push({ start: unit.start, end: unit.end, tokens: unit.tokens, option: false });
      continue;
    }
    const next = units[index + 1];
    if (next !== void 0 && isValueUnit(text, next)) {
      const combinedWidth = measure(text.slice(unit.start, next.end));
      const valueWidth = measure(text.slice(next.start, next.end));
      if (combinedWidth <= splitLimit + 0.01 || valueWidth > splitLimit + 0.01) {
        groups.push({
          start: unit.start,
          end: next.end,
          tokens: [...unit.tokens, ...next.tokens],
          option: true
        });
        index += 1;
        continue;
      }
    }
    groups.push({ start: unit.start, end: unit.end, tokens: unit.tokens, option: true });
  }
  return groups;
}
function isLineBreakConnector(text, token) {
  if (token.kind !== "operator") return false;
  return CONNECTORS.has(text.slice(token.start, token.end));
}
function splitSegments(text, tokens) {
  const segments = [];
  let current = [];
  const flush = () => {
    if (current.length === 0) return;
    segments.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      tokens: current
    });
    current = [];
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    current.push(token);
    if (!isLineBreakConnector(text, token)) continue;
    while (index + 1 < tokens.length && tokens[index + 1].kind === "whitespace") {
      index += 1;
      current.push(tokens[index]);
    }
    flush();
  }
  flush();
  if (segments.length === 0) {
    return [{ start: 0, end: text.length, tokens }];
  }
  return segments;
}
function connectorSuffixStart(text, tokens, fallback) {
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.kind === "whitespace") continue;
    return isConnectorToken(text, token) ? token.start : fallback;
  }
  return fallback;
}
function wrapShellLine(line, maxWidth, measure) {
  const text = line.text;
  if (text === "") return [{ start: 0, end: 0, indent: 0 }];
  if (!(maxWidth > 0)) return [{ start: 0, end: text.length, indent: 0 }];
  const graphemes = graphemeRanges(text);
  let tokens = line.tokens;
  let cursor = 0;
  let covered = true;
  for (const token of tokens) {
    if (token.start > cursor) {
      covered = false;
      break;
    }
    cursor = Math.max(cursor, token.end);
  }
  if (cursor < text.length) covered = false;
  if (!covered || tokens.length === 0) {
    tokens = [{ start: 0, end: text.length, kind: line.kind === "heredoc" ? "heredoc" : "plain" }];
  }
  const indentWidth = measure(" ".repeat(CONTINUATION_INDENT));
  const indentation = indentWidth + 1 < maxWidth ? CONTINUATION_INDENT : 0;
  const continuationWidth = indentation > 0 ? indentWidth : 0;
  const splitLimit = Math.max(1, maxWidth - continuationWidth);
  const rows = [];
  for (const segment of splitSegments(text, tokens)) {
    const segmentText = text.slice(segment.start, segment.end);
    if (measure(segmentText) <= maxWidth + 0.01) {
      rows.push({ start: segment.start, end: segment.end, indent: 0 });
      continue;
    }
    const groups = buildGroups(text, buildUnits(text, segment.tokens), splitLimit, measure);
    const segmentRows = [];
    let rowOpen = false;
    let rowStart = -1;
    let rowEnd = -1;
    let rowWidth = 0;
    let rowIndent = 0;
    let rowCount = 0;
    const flushRow = () => {
      if (rowOpen && rowStart >= 0) segmentRows.push({ start: rowStart, end: rowEnd, indent: rowIndent });
      rowOpen = false;
      rowStart = -1;
      rowEnd = -1;
      rowWidth = 0;
    };
    const beginRow = () => {
      rowIndent = rowCount === 0 ? 0 : indentation;
      rowCount += 1;
      rowOpen = true;
      rowStart = -1;
      rowEnd = -1;
      rowWidth = 0;
    };
    const rowAvailable = () => maxWidth - (rowIndent > 0 ? continuationWidth : 0);
    const appendRow = (start, end, width) => {
      if (!rowOpen) beginRow();
      if (rowStart < 0) rowStart = start;
      rowEnd = end;
      rowWidth += width;
    };
    for (const group of groups) {
      const groupText = text.slice(group.start, group.end);
      const groupWidth = measure(groupText);
      if (group.option && rowOpen) flushRow();
      if (!rowOpen) beginRow();
      if (rowStart >= 0 && rowWidth + groupWidth > rowAvailable() + 0.01) {
        flushRow();
        beginRow();
      }
      if (groupWidth <= rowAvailable() + 0.01) {
        appendRow(group.start, group.end, groupWidth);
        continue;
      }
      if (rowStart >= 0) {
        flushRow();
        beginRow();
      }
      const suffixStart = connectorSuffixStart(text, group.tokens, group.end);
      const suffix = suffixStart < group.end ? text.slice(suffixStart, group.end) : "";
      const suffixWidth = suffix === "" ? 0 : measure(suffix);
      const reserveSuffix = suffix !== "" && suffixWidth < splitLimit && suffixStart > group.start;
      const prefixEnd = reserveSuffix ? suffixStart : group.end;
      const prefixLimit = reserveSuffix ? Math.max(1, splitLimit - suffixWidth) : splitLimit;
      const pieces = splitRange(graphemes, text, group.start, prefixEnd, prefixLimit, measure);
      pieces.forEach((piece, index) => {
        if (index > 0) {
          flushRow();
          beginRow();
        }
        appendRow(piece.start, piece.end, measure(text.slice(piece.start, piece.end)));
        if (index === pieces.length - 1 && reserveSuffix) appendRow(suffixStart, group.end, suffixWidth);
      });
    }
    flushRow();
    rows.push(...segmentRows);
  }
  return rows.length > 0 ? rows : [{ start: 0, end: text.length, indent: 0 }];
}
function layoutShell(command, maxWidth, measure) {
  return tokenizeShell(command).map((line) => ({
    ...line,
    rows: wrapShellLine(line, maxWidth, measure)
  }));
}
export {
  isConnector,
  layoutShell,
  tokenizeShell,
  wrapShellLine
};
