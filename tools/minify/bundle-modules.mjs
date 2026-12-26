// Gom các module ES của app (src/js/modules/main.js và mọi file nó import) thành một khối script (IIFE) bằng esbuild,
// hoặc (khi truyền --chunks-json) tách thành phần lõi (core) + 4 khối tải lười (chunk-reports.js, chunk-export.js, chunk-admin.js, chunk-setup.js).
// In kết quả ra stdout. Dùng bởi build.py và unit test (tests/helpers/main-script.js).
// Không thu gọn ở bước này: build.py --minify thu gọn cả index.html và các chunk sau.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, buildSync, transformSync } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MODS = path.join(ROOT, "src/js/modules");

const CHUNK_FILENAMES = {
  reports: "chunk-reports.js",
  export: "chunk-export.js",
  admin: "chunk-admin.js",
  setup: "chunk-setup.js"
};

// V22.1: mỗi file tự khai báo khối tải lười ở dòng đầu: "// @chunk reports|export|admin|setup" (không có = khối chính).
const chunkCache = new Map();
function chunkOf(relPath) {
  if (!chunkCache.has(relPath)) {
    let c = null;
    try { const m = /^\/\/ @chunk (reports|export|admin|setup)\b/.exec(fs.readFileSync(path.join(MODS, relPath), "utf8").slice(0, 64)); if (m) c = m[1]; } catch { c = null; }
    chunkCache.set(relPath, c);
  }
  return chunkCache.get(relPath);
}

const listJs = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? listJs(path.join(d, e.name)) : (e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
const toRel = (abs, modsDir = MODS) => "./" + path.relative(modsDir, abs).split(path.sep).join("/");

function tryLoadEspree() {
  if (process.env.HNI23_NO_ESPREE === "1") return null;
  const lintPkg = path.join(ROOT, "tools/lint/package.json");
  const espreeDir = path.join(ROOT, "tools/lint/node_modules/espree");
  if (!fs.existsSync(lintPkg) || !fs.existsSync(espreeDir)) return null;
  try {
    const req = createRequire(lintPkg);
    return req("espree");
  } catch {
    return null;
  }
}

function parseWithEspree(espree, absPath) {
  const src = fs.readFileSync(absPath, "utf8");
  const ast = espree.parse(src, { ecmaVersion: 2023, sourceType: "module" });
  const exports = new Map();
  const imports = [];
  for (const st of ast.body) {
    if (st.type === "ImportDeclaration") {
      const specifiers = (st.specifiers || []).map((sp) => {
        if (sp.type === "ImportSpecifier") return { type: "named", imported: sp.imported.name, local: sp.local.name };
        if (sp.type === "ImportDefaultSpecifier") return { type: "default", imported: "default", local: sp.local.name };
        return { type: "namespace", imported: "*", local: sp.local.name };
      });
      imports.push({ source: st.source.value, specifiers });
    } else if (st.type === "ExportNamedDeclaration") {
      if (st.declaration) {
        const d = st.declaration;
        if (d.type === "FunctionDeclaration" && d.id) exports.set(d.id.name, "function");
        else if (d.type === "VariableDeclaration") {
          for (const decl of d.declarations) {
            if (decl.id && decl.id.type === "Identifier") exports.set(decl.id.name, d.kind);
          }
        } else if (d.type === "ClassDeclaration" && d.id) exports.set(d.id.name, "class");
      } else if (st.specifiers) {
        for (const sp of st.specifiers) exports.set(sp.exported.name, "reexport");
      }
    } else if (st.type === "ExportDefaultDeclaration") {
      exports.set("default", "default");
    }
  }
  return { exports, imports };
}

const REGEX_PREV_KEYWORDS = new Set([
  "return", "throw", "case", "delete", "void", "typeof", "in", "instanceof",
  "of", "await", "yield", "new", "else", "do", "export", "default"
]);
const REGEX_PREV_PUNCTS = new Set([
  "(", "[", "{", ",", ";", ":", "?", "=", "!", "&", "|", "^", "~",
  "+", "-", "*", "%", "<", ">", "/", "=>"
]);
const CONT_KEYWORDS = new Set(["else", "catch", "finally", "while", "in", "instanceof", "of"]);
const CONT_PUNCTS = new Set([
  ";", ",", ".", "?.", "(", "[", ")", "]", "?", ":", "+", "-", "*", "/",
  "%", "&", "|", "^", "=", "!", "<", ">", "++", "--"
]);

function tokenizeJS(code) {
  const tokens = [];
  const tplBraceStack = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;
  const n = code.length;
  let prevSig = null;
  let prevPrevSig = null;
  const pendingParenStack = [];

  const isIdStart = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$" || c.charCodeAt(0) >= 128;
  const isIdPart = (c) => isIdStart(c) || (c >= "0" && c <= "9");

  const scanTemplateSegment = (fromIdx) => {
    let j = fromIdx;
    while (j < n) {
      const ch = code[j];
      if (ch === "\\") { j += 2; continue; }
      if (ch === "`") return { next: j + 1, interp: false };
      if (ch === "$" && code[j + 1] === "{") return { next: j + 2, interp: true };
      j++;
    }
    return { next: n, interp: false };
  };

  const pushTok = (tok) => {
    tokens.push(tok);
    prevPrevSig = prevSig;
    prevSig = tok;
  };

  while (i < n) {
    const ch = code[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v") {
      i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < n && code[i] !== "\n" && code[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "\"" || ch === "'") {
      const quote = ch;
      let val = "";
      i++;
      while (i < n) {
        const c = code[i++];
        if (c === "\\") {
          if (i < n) {
            const esc = code[i++];
            if (esc === "n") val += "\n";
            else if (esc === "r") val += "\r";
            else if (esc === "t") val += "\t";
            else val += esc;
          }
        } else if (c === quote) {
          break;
        } else {
          val += c;
        }
      }
      pushTok({ type: "str", value: val, braceDepth, parenDepth, bracketDepth });
      continue;
    }
    if (ch === "`") {
      const seg = scanTemplateSegment(i + 1);
      if (seg.interp) {
        tplBraceStack.push(braceDepth);
        braceDepth++;
      } else {
        pushTok({ type: "tpl", value: "`", braceDepth, parenDepth, bracketDepth });
      }
      i = seg.next;
      continue;
    }
    const prevWasProp = prevPrevSig && prevPrevSig.type === "punct" && (prevPrevSig.value === "." || prevPrevSig.value === "?.");
    if (ch === "/" && (
      !prevSig ||
      (prevSig.type === "punct" && REGEX_PREV_PUNCTS.has(prevSig.value)) ||
      (prevSig.type === "id" && !prevWasProp && REGEX_PREV_KEYWORDS.has(prevSig.value)) ||
      (prevSig.type === "punct" && prevSig.value === ")" && prevSig._ctrlHeader)
    )) {
      i++;
      let inClass = false;
      while (i < n) {
        const c = code[i++];
        if (c === "\\") { i++; continue; }
        if (c === "[") inClass = true;
        else if (c === "]" && inClass) inClass = false;
        else if (c === "/" && !inClass) break;
      }
      while (i < n && isIdPart(code[i])) i++;
      pushTok({ type: "regex", value: "/", braceDepth, parenDepth, bracketDepth });
      continue;
    }
    if (isIdStart(ch)) {
      let j = i + 1;
      while (j < n && isIdPart(code[j])) j++;
      pushTok({ type: "id", value: code.slice(i, j), braceDepth, parenDepth, bracketDepth });
      i = j;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && code[i + 1] >= "0" && code[i + 1] <= "9")) {
      let j = i + 1;
      while (j < n && (isIdPart(code[j]) || code[j] === "." || ((code[j] === "+" || code[j] === "-") && (code[j - 1] === "e" || code[j - 1] === "E")))) j++;
      pushTok({ type: "num", value: code.slice(i, j), braceDepth, parenDepth, bracketDepth });
      i = j;
      continue;
    }
    if (ch === "}" && tplBraceStack.length && braceDepth - 1 === tplBraceStack[tplBraceStack.length - 1]) {
      tplBraceStack.pop();
      braceDepth--;
      const seg = scanTemplateSegment(i + 1);
      if (seg.interp) {
        tplBraceStack.push(braceDepth);
        braceDepth++;
      } else {
        pushTok({ type: "tpl", value: "`", braceDepth, parenDepth, bracketDepth });
      }
      i = seg.next;
      continue;
    }

    let val = ch;
    if (ch === "=" && code[i + 1] === ">") { val = "=>"; i += 2; }
    else if ((ch === "+" && code[i + 1] === "+") || (ch === "-" && code[i + 1] === "-")) { val = ch + ch; i += 2; }
    else if (ch === "." && code[i + 1] === "." && code[i + 2] === ".") { val = "..."; i += 3; }
    else if (ch === "?" && code[i + 1] === "." && !(code[i + 2] >= "0" && code[i + 2] <= "9")) { val = "?."; i += 2; }
    else { i++; }

    let ctrlHeader = false;
    if (val === "(") {
      const isCtrl = prevSig && prevSig.type === "id" && (prevSig.value === "if" || prevSig.value === "while" || prevSig.value === "for" || prevSig.value === "with");
      pendingParenStack.push(!!isCtrl);
    } else if (val === ")") {
      ctrlHeader = !!pendingParenStack.pop();
    }

    const tok = { type: "punct", value: val, braceDepth, parenDepth, bracketDepth };
    if (ctrlHeader) tok._ctrlHeader = true;
    pushTok(tok);

    if (val === "{") braceDepth++;
    else if (val === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (val === "(") parenDepth++;
    else if (val === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (val === "[") bracketDepth++;
    else if (val === "]") bracketDepth = Math.max(0, bracketDepth - 1);
  }
  return tokens;
}

function parseBindingIds(tokens, startIdx) {
  const names = [];
  if (startIdx >= tokens.length) return { names, nextIdx: startIdx };
  const baseBrace = tokens[startIdx].braceDepth;
  const baseParen = tokens[startIdx].parenDepth;
  const baseBracket = tokens[startIdx].bracketDepth;
  let i = startIdx;
  let expectingBinding = true;
  while (i < tokens.length) {
    const t = tokens[i];
    const dBrace = t.braceDepth - baseBrace;
    const dParen = t.parenDepth - baseParen;
    const dBrack = t.bracketDepth - baseBracket;
    if (dBrace < 0 || dParen < 0 || dBrack < 0) break;
    if (dBrace === 0 && dParen === 0 && dBrack === 0 && t.type === "punct" && t.value === ";") { i++; break; }
    if (expectingBinding) {
      if ((t.type === "str" || t.type === "num") && dBrace > 0 && tokens[i + 1]?.type === "punct" && tokens[i + 1].value === ":") {
        i += 2;
        continue;
      }
      if (t.type === "id" && t.value !== "await" && t.value !== "of") {
        const nxt = tokens[i + 1];
        if (dBrace > 0 && nxt && nxt.type === "punct" && nxt.value === ":") {
          i += 2;
          continue;
        }
        names.push(t.value);
        i++;
        expectingBinding = false;
        continue;
      }
      if (t.type === "punct" && t.value === "[" && dBrace > 0) {
        let scan = i + 1;
        let brk = 1;
        while (scan < tokens.length && brk > 0) {
          if (tokens[scan].type === "punct" && tokens[scan].value === "[") brk++;
          else if (tokens[scan].type === "punct" && tokens[scan].value === "]") brk--;
          scan++;
        }
        if (tokens[scan]?.type === "punct" && tokens[scan].value === ":") {
          i = scan + 1;
          continue;
        }
        i++;
        continue;
      }
      if (t.type === "punct" && (t.value === "{" || t.value === "[" || t.value === "..." || t.value === ",")) {
        i++;
        continue;
      }
      if (t.type === "punct" && (t.value === "}" || t.value === "]")) {
        i++;
        expectingBinding = false;
        continue;
      }
    }
    if (t.type === "punct" && t.value === "=" && dParen === 0) {
      const targetBrace = dBrace;
      const targetBrack = dBrack;
      i++;
      while (i < tokens.length) {
        const u = tokens[i];
        const ub = u.braceDepth - baseBrace;
        const up = u.parenDepth - baseParen;
        const uk = u.bracketDepth - baseBracket;
        if (ub === 0 && up === 0 && uk === 0 && u.type === "punct" && u.value === ";") break;
        if (ub === targetBrace && uk === targetBrack && up === 0 && u.type === "punct" && u.value === ",") {
          i++;
          expectingBinding = true;
          break;
        }
        if (ub < targetBrace || uk < targetBrack) break;
        if (u.type === "punct" && ((u.value === "}" && ub === targetBrace) || (u.value === "]" && uk === targetBrack))) {
          i++;
          expectingBinding = false;
          break;
        }
        i++;
      }
      continue;
    }
    if (t.type === "punct" && t.value === ",") {
      i++;
      expectingBinding = true;
      continue;
    }
    i++;
  }
  return { names, nextIdx: i };
}

function parseImportsFromTokens(tokens) {
  const imports = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.braceDepth !== 0 || t.parenDepth !== 0 || t.bracketDepth !== 0) continue;
    if (t.type !== "id" || t.value !== "import") continue;
    const prev = tokens[i - 1];
    if (prev && prev.type === "punct" && (prev.value === "." || prev.value === "?.")) continue;
    const nxt = tokens[i + 1];
    if (!nxt || (nxt.type === "punct" && (nxt.value === "(" || nxt.value === "."))) continue;
    if (nxt.type === "str") {
      imports.push({ source: nxt.value, specifiers: [] });
      i++;
      continue;
    }
    const specifiers = [];
    let j = i + 1;
    while (j < tokens.length) {
      const cur = tokens[j];
      if (cur.type === "id" && cur.value === "from" && cur.braceDepth === 0) break;
      if (cur.type === "punct" && cur.value === ";") break;
      if (cur.type === "punct" && cur.value === "*") {
        if (tokens[j + 1]?.type === "id" && tokens[j + 1].value === "as" && tokens[j + 2]?.type === "id") {
          specifiers.push({ type: "namespace", imported: "*", local: tokens[j + 2].value });
          j += 3;
          continue;
        }
      } else if (cur.type === "punct" && cur.value === "{") {
        j++;
        while (j < tokens.length && !(tokens[j].type === "punct" && tokens[j].value === "}")) {
          const sp = tokens[j];
          if ((sp.type === "id" || sp.type === "str") && sp.value !== ",") {
            const imported = sp.value;
            let local = imported;
            if (tokens[j + 1]?.type === "id" && tokens[j + 1].value === "as" && tokens[j + 2]?.type === "id") {
              local = tokens[j + 2].value;
              j += 3;
            } else {
              j++;
            }
            specifiers.push({ type: "named", imported, local });
          } else {
            j++;
          }
        }
        if (tokens[j]?.value === "}") j++;
        continue;
      } else if (cur.type === "id" && cur.value !== "as") {
        specifiers.push({ type: "default", imported: "default", local: cur.value });
      }
      j++;
    }
    if (tokens[j]?.type === "id" && tokens[j].value === "from" && tokens[j + 1]?.type === "str") {
      imports.push({ source: tokens[j + 1].value, specifiers });
      i = j + 1;
    }
  }
  return imports;
}

function parseWithEsbuildFallback(absPath) {
  const src = fs.readFileSync(absPath, "utf8");
  const metaRes = buildSync({
    entryPoints: [absPath],
    bundle: false,
    write: false,
    metafile: true,
    format: "esm",
    logLevel: "silent"
  });
  const outMeta = Object.values(metaRes.metafile.outputs)[0];
  const cleanCode = transformSync(src, { loader: "js", format: "esm", legalComments: "none", logLevel: "silent" }).code;

  const imports = parseImportsFromTokens(tokenizeJS(src));
  const cleanTokens = tokenizeJS(cleanCode);
  const localKinds = new Map();
  const resolvedExports = new Map();

  let atStmtStart = true;
  for (let i = 0; i < cleanTokens.length; i++) {
    const t = cleanTokens[i];
    if (t.braceDepth === 1 && t.parenDepth === 0 && t.bracketDepth === 0 && t.type === "punct" && t.value === "}") {
      const nxt = cleanTokens[i + 1];
      if (!nxt) break;
      const isCont = (nxt.type === "punct" && CONT_PUNCTS.has(nxt.value)) || (nxt.type === "id" && CONT_KEYWORDS.has(nxt.value));
      if (!isCont) atStmtStart = true;
      continue;
    }
    if (t.braceDepth !== 0 || t.parenDepth !== 0 || t.bracketDepth !== 0) continue;
    if (t.type === "punct" && t.value === ";") { atStmtStart = true; continue; }
    if (!atStmtStart) continue;
    atStmtStart = false;

    let isExportPrefix = false;
    let idx = i;
    if (cleanTokens[idx]?.type === "id" && cleanTokens[idx].value === "export") {
      isExportPrefix = true;
      idx++;
      const nxt = cleanTokens[idx];
      if (!nxt) break;
      if (nxt.type === "punct" && nxt.value === "{") {
        const pairs = [];
        let j = idx + 1;
        while (j < cleanTokens.length && !(cleanTokens[j].type === "punct" && cleanTokens[j].value === "}")) {
          const sp = cleanTokens[j];
          if (sp.type === "id" || sp.type === "str") {
            const local = sp.value;
            let exported = local;
            if (cleanTokens[j + 1]?.type === "id" && cleanTokens[j + 1].value === "as" && (cleanTokens[j + 2]?.type === "id" || cleanTokens[j + 2]?.type === "str")) {
              exported = cleanTokens[j + 2].value;
              j += 3;
            } else {
              j++;
            }
            pairs.push([local, exported]);
          } else {
            j++;
          }
        }
        if (cleanTokens[j]?.value === "}") j++;
        const isReexportFrom = cleanTokens[j]?.type === "id" && cleanTokens[j].value === "from";
        for (const [local, exported] of pairs) {
          if (isReexportFrom) resolvedExports.set(exported, "reexport");
          else if (exported === "default") resolvedExports.set("default", "default");
          else resolvedExports.set(exported, localKinds.get(local) || "reexport");
        }
        while (j < cleanTokens.length && !(cleanTokens[j].braceDepth === 0 && cleanTokens[j].type === "punct" && cleanTokens[j].value === ";")) j++;
        i = j;
        atStmtStart = true;
        continue;
      }
      if (nxt.type === "punct" && nxt.value === "*") {
        while (idx < cleanTokens.length && !(cleanTokens[idx].braceDepth === 0 && cleanTokens[idx].type === "punct" && cleanTokens[idx].value === ";")) idx++;
        i = idx;
        atStmtStart = true;
        continue;
      }
      if (nxt.type === "id" && nxt.value === "default") {
        resolvedExports.set("default", "default");
        idx++;
      }
    }

    let tok = cleanTokens[idx];
    if (tok?.type === "id" && tok.value === "async" && cleanTokens[idx + 1]?.type === "id" && cleanTokens[idx + 1].value === "function") {
      idx++;
      tok = cleanTokens[idx];
    }
    if (tok?.type === "id" && tok.value === "function") {
      let nIdx = idx + 1;
      if (cleanTokens[nIdx]?.type === "punct" && cleanTokens[nIdx].value === "*") nIdx++;
      if (cleanTokens[nIdx]?.type === "id") {
        const fnName = cleanTokens[nIdx].value;
        localKinds.set(fnName, "function");
        if (isExportPrefix) resolvedExports.set(fnName, "function");
      }
      let j = nIdx;
      while (j < cleanTokens.length && !(cleanTokens[j].braceDepth === 0 && cleanTokens[j].type === "punct" && cleanTokens[j].value === "{")) j++;
      if (j < cleanTokens.length) {
        j++;
        while (j < cleanTokens.length && cleanTokens[j].braceDepth > 0) j++;
        i = j - 1;
        atStmtStart = true;
        continue;
      }
    } else if (tok?.type === "id" && tok.value === "class") {
      if (cleanTokens[idx + 1]?.type === "id") {
        const clsName = cleanTokens[idx + 1].value;
        localKinds.set(clsName, "class");
        if (isExportPrefix) resolvedExports.set(clsName, "class");
      }
      let j = idx + 1;
      while (j < cleanTokens.length && !(cleanTokens[j].braceDepth === 0 && cleanTokens[j].type === "punct" && cleanTokens[j].value === "{")) j++;
      if (j < cleanTokens.length) {
        j++;
        while (j < cleanTokens.length && cleanTokens[j].braceDepth > 0) j++;
        i = j - 1;
        atStmtStart = true;
        continue;
      }
    } else if (tok?.type === "id" && (tok.value === "const" || tok.value === "let" || tok.value === "var")) {
      const kind = tok.value;
      const { names, nextIdx } = parseBindingIds(cleanTokens, idx + 1);
      for (const nm of names) {
        localKinds.set(nm, kind);
        if (isExportPrefix) resolvedExports.set(nm, kind);
      }
      i = nextIdx - 1;
      atStmtStart = true;
      continue;
    }
  }

  const outSet = new Set(outMeta.exports || []);
  const orderedNames = [];
  const seen = new Set();
  for (const name of localKinds.keys()) {
    if (outSet.has(name) && !seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }
  for (const name of outMeta.exports || []) {
    if (!seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }

  const exports = new Map();
  for (const name of orderedNames) {
    if (name === "default") exports.set("default", "default");
    else exports.set(name, resolvedExports.get(name) || "reexport");
  }
  return { exports, imports };
}

function analyzeModules(modsDir = MODS, opts = {}) {
  const useEspree = opts.useEspree !== false;
  const espree = useEspree ? tryLoadEspree() : null;
  const allFiles = listJs(modsDir).sort();
  const moduleInfo = new Map();
  for (const abs of allFiles) {
    moduleInfo.set(abs, espree ? parseWithEspree(espree, abs) : parseWithEsbuildFallback(abs));
  }

  // Kiểm tra an toàn lúc build: Core hoặc chunk khác chỉ được import hàm (function) từ chunk, cấm import const/let/class/namespace/default.
  const byChunk = { reports: [], export: [], admin: [], setup: [] };
  const coreFiles = [];
  for (const abs of allFiles) {
    const rel = toRel(abs, modsDir);
    const c = chunkOf(rel);
    if (c) byChunk[c].push(abs);
    else if (path.basename(abs) !== "main.js") coreFiles.push(abs);
  }

  for (const abs of allFiles) {
    const relImporter = toRel(abs, modsDir);
    const importerChunk = chunkOf(relImporter);
    const info = moduleInfo.get(abs);
    for (const imp of info.imports) {
      if (!imp.source.startsWith(".")) continue;
      const targetAbs = path.resolve(path.dirname(abs), imp.source);
      const relTarget = toRel(targetAbs, modsDir);
      if (relTarget.startsWith("../")) continue;
      const targetChunk = chunkOf(relTarget);
      if (!targetChunk || targetChunk === importerChunk) continue;
      const targetInfo = moduleInfo.get(targetAbs);
      if (!targetInfo) {
        throw new Error(`Build safety error: ${relImporter} imports unknown chunk module ${relTarget}`);
      }
      for (const sp of imp.specifiers) {
        if (sp.type !== "named") {
          throw new Error(`Build safety error: ${relImporter} uses ${sp.type} import from chunk "${targetChunk}" (${relTarget}); only named function imports are allowed`);
        }
        const kind = targetInfo.exports.get(sp.imported);
        if (!kind) {
          throw new Error(`Build safety error: ${relImporter} imports missing symbol "${sp.imported}" from chunk "${targetChunk}" (${relTarget})`);
        }
        if (kind !== "function") {
          throw new Error(`Build safety error: ${relImporter} imports non-function export "${sp.imported}" (${kind}) from chunk "${targetChunk}" (${relTarget})`);
        }
      }
    }
  }

  for (const [cname, clist] of Object.entries(byChunk)) {
    const seen = new Map();
    for (const abs of clist) {
      const info = moduleInfo.get(abs);
      for (const name of info.exports.keys()) {
        if (seen.has(name)) {
          throw new Error(`Build safety error: duplicate export "${name}" in chunk "${cname}" (${seen.get(name)} vs ${toRel(abs, modsDir)})`);
        }
        seen.set(name, toRel(abs, modsDir));
      }
    }
  }

  return { allFiles, moduleInfo, byChunk, coreFiles };
}

function buildSingleBundle(modsDir = MODS) {
  const res = buildSync({
    entryPoints: [path.join(modsDir, "main.js")],
    bundle: true,
    format: "iife",
    platform: "browser",
    charset: "utf8",
    legalComments: "none",
    write: false,
    logLevel: "silent"
  });
  return res.outputFiles[0].text;
}

async function buildChunksBundle(modsDir = MODS, opts = {}) {
  const { moduleInfo, byChunk, coreFiles } = analyzeModules(modsDir, opts);
  const chunkLoaderAbs = path.join(modsDir, "core/chunk-loader.js");

  function makeChunkShimContent(abs, chunkName, useCoreBridge) {
    const info = moduleInfo.get(abs);
    const fnNames = [];
    for (const [name, kind] of info.exports.entries()) {
      if (kind === "function") fnNames.push(name);
    }
    const loaderImport = useCoreBridge
      ? `import { callChunkFn } from "./core/chunk-loader.js";`
      : `import { callChunkFn } from ${JSON.stringify(chunkLoaderAbs)};`;
    return [
      loaderImport,
      ...fnNames.map((fn) => `export function ${fn}(...args) { return callChunkFn(${JSON.stringify(chunkName)}, ${JSON.stringify(fn)}, ...args); }`)
    ].join("\n");
  }

  const bridgeKey = (rel) => rel.replace(/chunk-/g, "chk_");

  const coreInitCode = [
    ...coreFiles.map((f, i) => `import * as __c${i} from ${JSON.stringify(toRel(f, modsDir))};`),
    `import { registerChunkRuntime as __regRt, registerChunkExports as __regExp, resolveChunkModule as __resMod } from "./core/chunk-loader.js";`,
    `const __CORE_MODS = Object.freeze({`,
    ...coreFiles.map((f, i) => `  ${JSON.stringify(bridgeKey(toRel(f, modsDir)))}: __c${i},`),
    `});`,
    `__regRt((spec) => {`,
    `  if (!Object.prototype.hasOwnProperty.call(__CORE_MODS, spec)) throw new Error("Missing core module: " + spec);`,
    `  return __CORE_MODS[spec];`,
    `});`,
    `globalThis.__hniChunkRuntime = { resolve: __resMod, register: __regExp };`
  ].join("\n");

  const coreInitPlugin = {
    name: "core-init",
    setup(b) {
      b.onResolve({ filter: /^\.\/__chunk_runtime_init$/ }, () => ({ path: "__chunk_runtime_init", namespace: "core-init" }));
      b.onLoad({ filter: /.*/, namespace: "core-init" }, () => ({ contents: coreInitCode, resolveDir: modsDir, loader: "js" }));
    }
  };

  const chunkShimPlugin = {
    name: "chunk-shim",
    setup(b) {
      b.onResolve({ filter: /\.js$/ }, (args) => {
        if (args.namespace !== "file" || !args.resolveDir) return;
        const abs = path.resolve(args.resolveDir, args.path);
        const rel = toRel(abs, modsDir);
        if (rel.startsWith("../")) return;
        const targetChunk = chunkOf(rel);
        if (targetChunk) return { path: rel, namespace: "chunk-shim", pluginData: { abs, targetChunk } };
      });
      b.onLoad({ filter: /.*/, namespace: "chunk-shim" }, (args) => ({
        contents: makeChunkShimContent(args.pluginData.abs, args.pluginData.targetChunk, false),
        resolveDir: modsDir,
        loader: "js"
      }));
    }
  };

  const coreRes = await build({
    stdin: {
      contents: `import "./__chunk_runtime_init";\nimport "./main.js";\n`,
      resolveDir: modsDir,
      sourcefile: "core-entry.js",
      loader: "js"
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    charset: "utf8",
    legalComments: "none",
    write: false,
    logLevel: "silent",
    plugins: [coreInitPlugin, chunkShimPlugin]
  });

  const chunks = {};
  for (const [cname, clist] of Object.entries(byChunk)) {
    const chunkDepPlugin = {
      name: `chunk-dep-${cname}`,
      setup(b) {
        b.onResolve({ filter: /\.js$/ }, (args) => {
          // V25.4: khối này gọi sang khối khác qua chunk-loader.js của khối chính; gom riêng 1 bản thì bản đó không biết khối nào đã tải.
          if ((args.namespace !== "file" && args.namespace !== "chunk-cross-shim") || !args.resolveDir) return;
          const abs = path.resolve(args.resolveDir, args.path);
          const rel = toRel(abs, modsDir);
          if (rel.startsWith("../")) return;
          const tc = chunkOf(rel);
          if (tc === null) return { path: String(coreFiles.indexOf(abs)), namespace: "c", pluginData: { rel } }; // esbuild ghi "namespace:path" vào file, để ngắn cho nhẹ
          if (tc !== cname) return { path: rel, namespace: "chunk-cross-shim", pluginData: { abs, targetChunk: tc } };
        });
        b.onLoad({ filter: /.*/, namespace: "c" }, (args) => ({
          contents: `module.exports = globalThis.__hniChunkRuntime.resolve(${JSON.stringify(bridgeKey(args.pluginData.rel))});`,
          loader: "js"
        }));
        b.onLoad({ filter: /.*/, namespace: "chunk-cross-shim" }, (args) => ({
          contents: makeChunkShimContent(args.pluginData.abs, args.pluginData.targetChunk, true),
          resolveDir: modsDir,
          loader: "js"
        }));
      }
    };

    const entrySrc = [
      ...clist.map((f, i) => `import * as __m${i} from ${JSON.stringify(toRel(f, modsDir))};`),
      `const __exp = Object.assign({}, ${clist.map((_, i) => `__m${i}`).join(", ")});`,
      `globalThis.__hniChunkRuntime.register(${JSON.stringify(cname)}, __exp);`
    ].join("\n");

    const cRes = await build({
      stdin: {
        contents: entrySrc,
        resolveDir: modsDir,
        sourcefile: `chunk-${cname}-entry.js`,
        loader: "js"
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      charset: "utf8",
      legalComments: "none",
      write: false,
      logLevel: "silent",
      plugins: [chunkDepPlugin]
    });
    chunks[CHUNK_FILENAMES[cname]] = cRes.outputFiles[0].text.replace(/\n+$/, "");
  }

  return {
    core: coreRes.outputFiles[0].text.replace(/\n+$/, ""),
    chunks
  };
}

function writeStdout(text) {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (err) => (err ? reject(err) : resolve()));
  });
}

async function main() {
  const chunksJson = process.argv.includes("--chunks-json");
  if (!chunksJson) {
    await writeStdout(buildSingleBundle(MODS));
    return;
  }
  const result = await buildChunksBundle(MODS);
  await writeStdout(JSON.stringify(result));
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isMain) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}

export {
  CHUNK_FILENAMES,
  analyzeModules,
  buildChunksBundle,
  buildSingleBundle,
  chunkOf,
  parseWithEsbuildFallback,
  parseWithEspree,
  tryLoadEspree
};
