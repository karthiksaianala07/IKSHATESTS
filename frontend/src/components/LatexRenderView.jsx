import React from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { normalizeLatexDelimiters, convertUnicodeMathToLatex } from '../utils/mathPasteNormalizer';

// Preprocessor to detect math formulas that are not wrapped in $ and wrap them.
function autoWrapMath(text) {
  if (!text) return text;

  // 1. Normalize LaTeX delimiters (\(..\) -> $..$, \[..\] -> $$..$$)
  let normalized = normalizeLatexDelimiters(text);

  // 2. Convert Unicode math characters (superscripts, subscripts, roots, Greek letters)
  normalized = convertUnicodeMathToLatex(normalized);

  // Normalize newline literals safely without touching LaTeX commands starting with \n
  normalized = normalized.replace(/\\n(?![a-z])|\\n(?=(?:[ivx]+|[a-d])\))/g, '\n');

  const trimmed = normalized.trim();
  // Only short-circuit when the entire string is a SINGLE math block with no inner '$' delimiters
  if (
    (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.slice(2, -2).indexOf('$') === -1) ||
    (trimmed.startsWith('$') && trimmed.endsWith('$') && trimmed.slice(1, -1).indexOf('$') === -1)
  ) {
    return normalized;
  }

  const stopWords = new Set([
    'be', 'is', 'of', 'in', 'at', 'to', 'or', 'by', 'if', 'an', 'on', 'as', 'so', 'do', 'no', 'we', 'he', 'it', 'me', 'my', 'us', 'go',
    'the', 'and', 'for', 'but', 'yet', 'nor', 'all', 'any', 'are', 'was', 'were', 'has', 'had', 'have', 'out', 'our', 'his', 'her', 'its',
    'not', 'can', 'may', 'new', 'old', 'one', 'two', 'few', 'who', 'how', 'why', 'she', 'him', 'you', 'then', 'than', 'this', 'that', 'with'
  ]);

  // If the whole string is an unwrapped pure LaTeX formula (with NO existing '$' delimiters!), wrap it completely.
  // Checking !trimmed.includes('$') is critical: wrapping a string that already has $...$ inverts EVERY math/text segment!
  const words = trimmed.toLowerCase().match(/\b[a-z]{2,}\b/g) || [];
  const hasStopWord = words.some(w => stopWords.has(w));
  if (
    !trimmed.includes('$') &&
    !hasStopWord &&
    (trimmed.startsWith('\\') || /\\(?:frac|sqrt|vec|lim|sum|int|pm|times|to|infty|displaystyle)\b/.test(trimmed))
  ) {
    return `$${trimmed}$`;
  }

  // Merge split math spans where \left ... \right was broken by inner $...$ or $$...$$ delimiters
  for (let pass = 0; pass < 5; pass++) {
    // 1. Merge 3 adjacent $...$ / $$...$$ blocks split across \left ... \right
    //    e.g. "$I = 4 sin \left(100t$ $-\frac{\pi}{3}$ $\right) A$"
    let merged = normalized.replace(
      /(\${1,2})([^$]*\\left\s*(?:\(|\[|\\\{|\||\\\|)[^$]*?)\${1,2}(\s*)\${1,2}([^$]+?)\${1,2}(\s*)\${1,2}([^$]*?\\right\s*(?:\)|\]|\\\}|\||\\\|)[^$]*?)\${1,2}/g,
      (m, openD, before, sp1, mid, sp2, after) => {
        if (before.includes('\\right') || after.includes('\\left')) return m;
        return `${openD}${before}${sp1}${mid}${sp2}${after}${openD}`;
      }
    );
    // 2. Merge bare \left ... \right wrapping an inner $...$ or $$...$$ block
    //    e.g. "I = 4 sin \left(100t $-\frac{\pi}{3}$ \right) A"
    merged = merged.replace(
      /(\\left\s*(?:\(|\[|\\\{|\||\\\|)[^$]*?)\${1,2}([^$]+?)\${1,2}([^$]*?\\right\s*(?:\)|\]|\\\}|\||\\\|))/g,
      (m, before, mid, after) => {
        if (before.includes('\\right') || after.includes('\\left')) return m;
        return `${before}${mid}${after}`;
      }
    );
    if (merged === normalized) break;
    normalized = merged;
  }

  // Split by existing math blocks ($ or $$) so we don't modify them
  const parts = normalized.split(/(\$\$[\s\S]*?\$\$|\$[\s\S]*?\$)/g);

  const processedParts = parts.map((part, idx) => {
    // If it's already a math block, keep it as is
    if (idx % 2 === 1) return part;

    // Contiguous token-based math scanner
    // Split text into tokens: fill-in-the-blank underscores, commands, words, symbols, spaces
    const tokenRegex = /(_{2,}|\\[a-zA-Z]+|[a-zA-Z]+|[0-9+=\-<>/*.,()\[\]!|':]+|\s+|.)/g;
    const tokens = part.match(tokenRegex) || [];

    const isMathKeyword = (word) => {
      const keywords = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'lim', 'min', 'max', 'deg', 'exp', 'det', 'div', 'grad', 'curl']);
      return keywords.has(word.toLowerCase());
    };

    const isMathCompatible = (token, depth) => {
      if (depth > 0) return true; // Inside {...}, everything belongs to the LaTeX command argument
      if (/^_{2,}$/.test(token)) return false; // Fill-in-the-blank underscores are plain text, not subscripts
      if (/^\s+$/.test(token)) return true;
      if (/^[0-9+=\-<>/*.,()\[\]!|':]+$/.test(token)) return true;
      if (token.startsWith('\\')) return true;
      if (/^[a-zA-Z]+$/.test(token)) {
        const lower = token.toLowerCase();
        return (token.length <= 2 && !stopWords.has(lower)) || isMathKeyword(token);
      }
      if (/^[\^_\\{}]$/.test(token)) return true;
      return false;
    };

    const isMathTrigger = (token) => {
      if (token.startsWith('\\') && token !== '\\n' && token !== '\\t' && token !== '\\r') return true;
      if (/^[\^_]$/.test(token)) return true;
      return false;
    };

    const blocks = [];
    let i = 0;
    while (i < tokens.length) {
      if (isMathCompatible(tokens[i], 0)) {
        let j = i;
        let hasTrigger = false;
        let braceDepth = 0;
        while (j < tokens.length) {
          const t = tokens[j];
          if (t === '{') braceDepth++;
          else if (t === '}' && braceDepth > 0) braceDepth--;

          if (isMathTrigger(t)) hasTrigger = true;

          if (!isMathCompatible(t, braceDepth) && braceDepth === 0) {
            break;
          }
          j++;
        }

        const blockTokens = tokens.slice(i, j);

        let startIdx = 0;
        while (startIdx < blockTokens.length && /^\s+$/.test(blockTokens[startIdx])) {
          startIdx++;
        }
        let endIdx = blockTokens.length;
        while (endIdx > startIdx && /^\s+$/.test(blockTokens[endIdx - 1])) {
          endIdx--;
        }

        const trimmedBlock = blockTokens.slice(startIdx, endIdx);
        const trimmedHasTrigger = trimmedBlock.some(t => isMathTrigger(t));

        if (trimmedHasTrigger && trimmedBlock.length > 0) {
          for (let k = 0; k < startIdx; k++) {
            blocks.push(blockTokens[k]);
          }
          const mathText = trimmedBlock.join('');
          blocks.push(`$${mathText}$`);
          for (let k = endIdx; k < blockTokens.length; k++) {
            blocks.push(blockTokens[k]);
          }
        } else {
          for (let k = i; k < j; k++) {
            blocks.push(tokens[k]);
          }
        }
        i = j;
      } else {
        blocks.push(tokens[i]);
        i++;
      }
    }

    return blocks.join('');
  });

  return processedParts.join('');
}

// Cleans LaTeX equation string for KaTeX compatibility
function cleanLatexForKatex(latex) {
  if (!latex) return '';
  let cleaned = latex.trim();
  // KaTeX supports 'aligned' instead of top-level 'align'
  cleaned = cleaned.replace(/\\begin\{align\*?\}/g, '\\begin{aligned}');
  cleaned = cleaned.replace(/\\end\{align\*?\}/g, '\\end{aligned}');
  // Strip empty subscripts/superscripts from Word OMML imports (e.g. SO_{2}_{} -> SO_{2}, Mn^{2+}^{} -> Mn^{2+})
  cleaned = cleaned.replace(/[_^]\{\s*\}/g, '');
  // Repair mismatched multi-matrix piecewise environments (e.g. \begin{Bmatrix}...\end{matrix}\begin{matrix}...\end{Bmatrix})
  cleaned = cleaned.replace(
    /\\begin\{Bmatrix\}([\s\S]*?)\\end\{Bmatrix\}/g,
    (m, body) => (body.includes('\\end{matrix}') || body.includes('\\begin{matrix}'))
      ? `\\left\\{ \\begin{matrix}${body}\\end{matrix} \\right.`
      : m
  );
  cleaned = cleaned.replace(
    /\\begin\{([bpvV])matrix\}([\s\S]*?)\\end\{\1matrix\}/g,
    (m, kind, body) => {
      if (!body.includes('\\end{matrix}') && !body.includes('\\begin{matrix}')) return m;
      const openMap = { b: '[', p: '(', v: '|', V: '\\|' };
      const closeMap = { b: ']', p: ')', v: '|', V: '\\|' };
      return `\\left${openMap[kind]} \\begin{matrix}${body}\\end{matrix} \\right${closeMap[kind]}`;
    }
  );
  // Repair mismatched matrix delimiters caused by earlier Word OMML import bug (e.g. \left[\begin{matrix}...\end{matrix}\right))
  cleaned = cleaned.replace(/\\left\[\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\)/g, '\\begin{bmatrix}$1\\end{bmatrix}');
  cleaned = cleaned.replace(/\\left\(\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\]/g, '\\begin{bmatrix}$1\\end{bmatrix}');
  cleaned = cleaned.replace(/\\left\[\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\./g, '\\begin{bmatrix}$1\\end{bmatrix}');
  cleaned = cleaned.replace(/\\left\|\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\)/g, '\\begin{vmatrix}$1\\end{vmatrix}');
  cleaned = cleaned.replace(/\\left\\\{\s*\\begin\{matrix\}([\s\S]*?)\\end\{matrix\}\s*\\right\)/g, '\\begin{Bmatrix}$1\\end{Bmatrix}');
  // Repair single-sided piecewise functions mistakenly saved with a closing bracket (\begin{bmatrix}, \begin{Bmatrix}, \left[...\right], \left\{...\right\})
  const isPiecewiseBody = (body) =>
    /(?:\\text\{\s*(?:for|if|when|otherwise)\s*\}|\b(?:for|if|when|otherwise)\b|\\leq?|\\geq?|\\neq|[<>])/i.test(body);
  cleaned = cleaned.replace(
    /\\begin\{([bB])matrix\}([\s\S]*?)\\end\{\1matrix\}/g,
    (m, kind, body) => {
      if (body.includes('\\end{matrix}') || body.includes('\\begin{matrix}')) return m;
      if (!isPiecewiseBody(body)) return m;
      const openDelim = kind === 'b' ? '[' : '\\{';
      return `\\left${openDelim} \\begin{matrix}${body}\\end{matrix} \\right.`;
    }
  );
  cleaned = cleaned.replace(
    /\\left(\[|\\\{)([\s\S]*?)\\right(\]|\\\}|\))/g,
    (m, openDelim, body) => {
      if (!body.includes('\\begin{matrix}') && !body.includes('\\\\')) return m;
      if (!isPiecewiseBody(body)) return m;
      return `\\left${openDelim}${body}\\right.`;
    }
  );
  // Repair vector/accent commands accidentally wrapped as literal text inside \text{...} or \textbackslash
  cleaned = cleaned.replace(/\\text\{\s*\\(vec|hat|bar|dot|ddot|overline|underline)\{([^}]+)\}\s*\}/g, '\\$1{$2}');
  cleaned = cleaned.replace(/\\textbackslash\s*(vec|hat|bar|dot|ddot|overline|underline)\s*\\?\{([^}\\]+)\\?\}/g, '\\$1{$2}');
  // Fix glued degree & Greek symbol commands from Word/OMML imports (e.g. ^{\circC} -> ^{\circ}C, \omegat -> \omega t, \sigmax -> \sigma x)
  cleaned = cleaned.replace(/\^\{\s*\\circ\s*([CFK])\s*\}/g, '^{\\circ}$1');
  cleaned = cleaned.replace(/\\circ(?=[A-Z])/g, '\\circ ');
  cleaned = cleaned.replace(/\\pi(?!tchfork)(?=[a-zA-Z])/g, '\\pi ');
  cleaned = cleaned.replace(/\\(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega|infty|partial|nabla|pm|mp|times|approx|equiv|propto|leq|geq|neq)(?=[a-zA-Z])/g, '\\$1 ');
  // Ensure math function operators have leading backslash: lim_{...} -> \lim_{...}
  cleaned = cleaned.replace(/(?<!\\)\b(sin|cos|tan|cot|sec|csc|log|ln|lim|exp|det|max|min|deg)\b(?=\s*[_^(])/g, '\\$1');
  return cleaned;
}

export default function LatexRenderer({ text = '', className = '' }) {
  if (!text) return null;

  // Preprocess text to wrap missing math blocks in $
  const formattedText = autoWrapMath(text);

  // Split text by block math ($$) and inline math ($)
  const parts = formattedText.split(/(\$\$[\s\S]*?\$\$|\$[\s\S]*?\$)/g);

  return (
    <span className={className}>
      {parts.map((part, index) => {
        if (part.startsWith('$$') && part.endsWith('$$')) {
          const rawMath = part.slice(2, -2);
          const math = cleanLatexForKatex(rawMath);
          try {
            const html = katex.renderToString(math, { displayMode: true, throwOnError: false });
            return <div key={index} dangerouslySetInnerHTML={{ __html: html }} className="my-3 py-1 overflow-x-auto overflow-y-hidden max-w-full animate-in fade-in" />;
          } catch (e) {
            console.error("KaTeX block math render error:", e);
            return <span key={index}>{part}</span>;
          }
        } else if (part.startsWith('$') && part.endsWith('$')) {
          const rawMath = part.slice(1, -1);
          let math = cleanLatexForKatex(rawMath);
          const strippedBlank = math.replace(/^\\(?:displaystyle|textstyle)\s*/, '').trim();
          if (/^_+$/.test(strippedBlank)) {
            return <span key={index}>{strippedBlank}</span>;
          }
          if (/\\(?:frac|dfrac|lim|sum|prod|int|iint|iiint|oint)\b/.test(math) && !math.startsWith('\\displaystyle') && !math.startsWith('\\textstyle')) {
            math = `\\displaystyle ${math}`;
          }
          try {
            const html = katex.renderToString(math, { displayMode: false, throwOnError: false });
            return <span key={index} dangerouslySetInnerHTML={{ __html: html }} className="inline-block align-middle mx-1 animate-in fade-in" />;
          } catch (e) {
            console.error("KaTeX inline math render error:", e);
            return <span key={index}>{part}</span>;
          }
        }

        // Render raw text with line breaks and markdown images (![alt](url)) preserved
        const imgSegments = part.split(/(!\[[^\]]*\]\([^)]+\))/g);
        return (
          <span key={index}>
            {imgSegments.map((seg, segIdx) => {
              const imgMatch = seg.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
              if (imgMatch) {
                return (
                  <img
                    key={segIdx}
                    src={imgMatch[2]}
                    alt={imgMatch[1] || 'Illustration'}
                    loading="lazy"
                    decoding="async"
                    className="max-h-72 w-auto max-w-full object-contain rounded-lg border border-slate-700/60 bg-black/20 p-1 my-2 block"
                  />
                );
              }
              return (
                <React.Fragment key={segIdx}>
                  {seg.split('\n').map((line, lineIdx) => (
                    <React.Fragment key={lineIdx}>
                      {lineIdx > 0 && <br />}
                      {line}
                    </React.Fragment>
                  ))}
                </React.Fragment>
              );
            })}
          </span>
        );
      })}
    </span>
  );
}
