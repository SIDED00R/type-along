import * as path from 'node:path';

/** 한 언어의 주석과 문자열 문법. 문자열 안의 주석 기호는 주석이 아니다. */
interface Syntax {
  line: string[];
  block: Array<[string, string]>;
  quotes: string[];
  /** 세 따옴표 문자열. escaped 는 역슬래시가 이스케이프이고 raw 는 아니다. */
  tripleQuotes?: 'escaped' | 'raw';
  /** 괄호 밖에서 줄에 세 따옴표 문자열만 있으면(독스트링) 주석으로 본다. */
  docstrings?: boolean;
  /** 정규식 리터럴 안은 주석으로 보지 않는다. */
  regexLiterals?: boolean;
  /** 줄 주석 기호의 자리. spaced 는 줄 시작이거나 앞이 공백·탭·;, lineStart 는 줄의 첫 공백 아닌 글자. */
  lineCommentAt?: 'spaced' | 'lineStart';
  /** url( 부터 ) 까지는 주석으로 보지 않는다. */
  cssUrl?: boolean;
}

const C_LIKE: Syntax = {
  line: ['//'],
  block: [['/*', '*/']],
  quotes: ['"', "'", '`'],
};
const JS_TS: Syntax = {...C_LIKE, regexLiterals: true};
const ESCAPED_TRIPLE: Syntax = {...C_LIKE, tripleQuotes: 'escaped'};
const RAW_TRIPLE: Syntax = {...C_LIKE, tripleQuotes: 'raw'};
const STYLE_SHEET: Syntax = {...C_LIKE, cssUrl: true};
const HASH: Syntax = {
  line: ['#'],
  block: [],
  quotes: ['"', "'"],
  lineCommentAt: 'spaced',
};
const DOCKERFILE: Syntax = {
  line: ['#'],
  block: [],
  quotes: ['"', "'"],
  lineCommentAt: 'lineStart',
};
const PYTHON: Syntax = {
  line: ['#'],
  block: [],
  quotes: ['"', "'"],
  tripleQuotes: 'escaped',
  docstrings: true,
};
const SQL: Syntax = {line: ['--'], block: [['/*', '*/']], quotes: ["'", '"']};
const LUA: Syntax = {line: ['--'], block: [['--[[', ']]']], quotes: ['"', "'"]};
const MARKUP: Syntax = {line: [], block: [['<!--', '-->']], quotes: []};
const CSS: Syntax = {line: [], block: [['/*', '*/']], quotes: ['"', "'"]};

const BY_EXTENSION: Record<string, Syntax> = {
  '.py': PYTHON,
  '.pyi': PYTHON,
  '.js': JS_TS,
  '.jsx': JS_TS,
  '.mjs': JS_TS,
  '.cjs': JS_TS,
  '.ts': JS_TS,
  '.tsx': JS_TS,
  '.mts': JS_TS,
  '.cts': JS_TS,
  '.java': ESCAPED_TRIPLE,
  '.swift': ESCAPED_TRIPLE,
  '.dart': ESCAPED_TRIPLE,
  '.kt': RAW_TRIPLE,
  '.kts': RAW_TRIPLE,
  '.scala': RAW_TRIPLE,
  '.cs': RAW_TRIPLE,
  '.c': C_LIKE,
  '.h': C_LIKE,
  '.cpp': C_LIKE,
  '.cc': C_LIKE,
  '.cxx': C_LIKE,
  '.hpp': C_LIKE,
  '.go': C_LIKE,
  '.php': C_LIKE,
  '.jsonc': C_LIKE,
  '.rs': {...C_LIKE, quotes: ['"']},
  '.scss': STYLE_SHEET,
  '.less': STYLE_SHEET,
  '.css': CSS,
  '.sh': HASH,
  '.bash': HASH,
  '.zsh': HASH,
  '.rb': HASH,
  '.pl': HASH,
  '.r': HASH,
  '.yml': HASH,
  '.yaml': HASH,
  '.toml': HASH,
  '.ps1': HASH,
  '.coffee': HASH,
  '.ex': HASH,
  '.exs': HASH,
  '.sql': SQL,
  '.lua': LUA,
  '.html': MARKUP,
  '.htm': MARKUP,
  '.xml': MARKUP,
  '.vue': MARKUP,
  '.svg': MARKUP,
};

const BY_NAME: Record<string, Syntax> = {
  dockerfile: DOCKERFILE,
  makefile: HASH,
};

/** 정규식 리터럴이 올 수 있는 자리 바로 앞의 글자. */
const REGEX_PRECEDERS = new Set([
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '~',
  '^',
]);
const REGEX_KEYWORDS =
  /(?:^|[^\w$])(?:return|typeof|case|in|of|delete|void|throw|new|yield|await)$/;

/**
 * text 안 주석의 [시작, 끝) 범위들. 줄 주석은 줄바꿈 앞까지이고, 닫히지 않은 블록 주석은 주석이 아니다.
 * 문법은 파일 확장자(없으면 파일 이름)로 고르고, 모르는 파일이면 빈 배열이다.
 */
export function commentRanges(
  text: string,
  filePath: string
): Array<[number, number]> {
  const syntax =
    BY_EXTENSION[path.extname(filePath).toLowerCase()] ??
    BY_NAME[path.basename(filePath).toLowerCase()];
  if (!syntax) {
    return [];
  }
  const ranges: Array<[number, number]> = [];
  let depth = 0;
  let position = 0;
  while (position < text.length) {
    const block = syntax.block.find(([open]) =>
      text.startsWith(open, position)
    );
    if (block) {
      const close = text.indexOf(block[1], position + block[0].length);
      if (close === -1) {
        position++;
        continue;
      }
      ranges.push([position, close + block[1].length]);
      position = close + block[1].length;
      continue;
    }
    if (
      syntax.line.some(marker => text.startsWith(marker, position)) &&
      lineCommentAllowed(text, position, syntax)
    ) {
      const newline = text.indexOf('\n', position);
      const end = newline === -1 ? text.length : newline;
      ranges.push([position, end]);
      position = end;
      continue;
    }
    if (
      syntax.cssUrl &&
      text.slice(position, position + 4).toLowerCase() === 'url('
    ) {
      position = urlEnd(text, position);
      continue;
    }
    const regex =
      syntax.regexLiterals && text[position] === '/'
        ? regexEnd(text, position)
        : undefined;
    if (regex !== undefined) {
      position = regex;
      continue;
    }
    const quote = syntax.quotes.find(candidate => text[position] === candidate);
    if (!quote) {
      depth = Math.max(
        0,
        depth +
          ('([{'.includes(text[position])
            ? 1
            : ')]}'.includes(text[position])
              ? -1
              : 0)
      );
      position++;
      continue;
    }
    const triple =
      syntax.tripleQuotes !== undefined &&
      text.startsWith(quote.repeat(3), position);
    const end = triple
      ? tripleStringEnd(
          text,
          position,
          quote,
          syntax.tripleQuotes === 'escaped'
        )
      : stringEnd(text, position, quote);
    const docstringStart =
      triple && syntax.docstrings && depth === 0
        ? standaloneStart(text, position, end)
        : undefined;
    if (docstringStart !== undefined) {
      ranges.push([docstringStart, end]);
    }
    position = end;
  }
  return ranges;
}

function lineCommentAllowed(
  text: string,
  position: number,
  syntax: Syntax
): boolean {
  const lineStart = text.lastIndexOf('\n', position - 1) + 1;
  if (syntax.lineCommentAt === 'lineStart') {
    return text.slice(lineStart, position).trim() === '';
  }
  if (syntax.lineCommentAt === 'spaced') {
    return (
      position === lineStart || [' ', '\t', ';'].includes(text[position - 1])
    );
  }
  return true;
}

/** url( 다음 ) 의 바로 뒤. 같은 줄에 ) 가 없으면 줄 끝이다. */
function urlEnd(text: string, start: number): number {
  const newline = text.indexOf('\n', start);
  const lineEnd = newline === -1 ? text.length : newline;
  const close = text.indexOf(')', start + 4);
  return close === -1 || close > lineEnd ? lineEnd : close + 1;
}

/**
 * start 의 / 가 정규식 리터럴을 시작하면 플래그까지 포함한 끝 위치, 아니면 undefined.
 * 같은 줄에서 문자 클래스 밖의 이스케이프 안 된 / 로 끝나야 하고, 그 전에 백틱이 나오면 정규식이 아니다.
 */
function regexEnd(text: string, start: number): number | undefined {
  if (
    text[start + 1] === '/' ||
    text[start + 1] === '*' ||
    !regexMayStart(text, start)
  ) {
    return undefined;
  }
  let inClass = false;
  for (let position = start + 1; position < text.length; position++) {
    const character = text[position];
    if (character === '\\') {
      position++;
    } else if (character === '\n' || character === '`') {
      return undefined;
    } else if (character === '[') {
      inClass = true;
    } else if (character === ']') {
      inClass = false;
    } else if (character === '/' && !inClass) {
      let end = position + 1;
      while (end < text.length && /[a-z]/i.test(text[end])) {
        end++;
      }
      return end;
    }
  }
  return undefined;
}

function regexMayStart(text: string, start: number): boolean {
  let position = start - 1;
  while (position >= 0 && (text[position] === ' ' || text[position] === '\t')) {
    position--;
  }
  if (
    position < 0 ||
    text[position] === '\n' ||
    REGEX_PRECEDERS.has(text[position])
  ) {
    return true;
  }
  return REGEX_KEYWORDS.test(
    text.slice(Math.max(0, position - 10), position + 1)
  );
}

/** 한 줄 문자열의 끝. 백틱 문자열만 줄을 넘는다. 닫히지 않으면 줄 끝이다. */
function stringEnd(text: string, start: number, quote: string): number {
  for (let position = start + 1; position < text.length; position++) {
    const character = text[position];
    if (character === '\\') {
      position++;
    } else if (character === quote) {
      return position + 1;
    } else if (character === '\n' && quote !== '`') {
      return position;
    }
  }
  return text.length;
}

function tripleStringEnd(
  text: string,
  start: number,
  quote: string,
  escaped: boolean
): number {
  const closer = quote.repeat(3);
  for (let position = start + 3; position < text.length; position++) {
    if (escaped && text[position] === '\\') {
      position++;
    } else if (text.startsWith(closer, position)) {
      return position + 3;
    }
  }
  return text.length;
}

/**
 * 문자열 앞에 들여쓰기와 접두 글자(r, b, f, u)만 있고 뒤에 공백이나 # 주석만 있으면 접두 글자를 포함한 시작 위치.
 * 아니면 undefined.
 */
function standaloneStart(
  text: string,
  start: number,
  end: number
): number | undefined {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const lineEnd = text.indexOf('\n', end);
  const before = /^([ \t]*)([rRbBfFuU]{0,2})$/.exec(
    text.slice(lineStart, start)
  );
  const after = text.slice(end, lineEnd === -1 ? text.length : lineEnd);
  return before && /^[ \t]*(#.*)?$/.test(after)
    ? lineStart + before[1].length
    : undefined;
}
