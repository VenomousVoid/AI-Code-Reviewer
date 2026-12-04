import path from 'node:path';
import type { ContextUnresolvedItem } from '@shared/schemas.ts';
import {
  Node,
  Project,
  SyntaxKind,
  ts,
  type SourceFile,
} from 'ts-morph';
import type { PullRequestFile } from '../github/github.app.ts';
import { compareAscii } from './archive.ts';
import { isTsJsFile, parsePullRequestDiff } from './diff.ts';
import { CONTEXT_LIMITS, type ContextLimits } from './limits.ts';
import type {
  ContextPackage,
  ContextSnippet,
  ParsedChangedFile,
  SnippetReason,
} from './types.ts';

export interface BuildContextInput {
  prFiles: readonly PullRequestFile[];
  sourceFiles: ReadonlyMap<string, string>;
  archiveTruncated?: boolean;
  archiveNotes?: readonly string[];
  skippedLargeFiles?: readonly string[];
  limits?: Partial<ContextLimits>;
}

const RESOLVE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
] as const;

const JS_EXTENSION_TO_TS_CANDIDATES: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx', '.js', '.jsx'],
  '.jsx': ['.tsx', '.jsx', '.ts', '.js'],
  '.mjs': ['.mts', '.mjs', '.ts', '.js'],
  '.cjs': ['.cts', '.cjs', '.ts', '.js'],
};

interface ParsedTsConfigInfo {
  baseUrl?: string;
  paths?: Record<string, string[]>;
  compilerOptions?: Record<string, unknown>;
}

function stripJsonComments(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') {
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseTsConfigInfo(raw?: string): ParsedTsConfigInfo {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(stripJsonComments(raw)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const obj = parsed as Record<string, unknown>;
    const compilerOpts = obj.compilerOptions;
    if (!compilerOpts || typeof compilerOpts !== 'object' || Array.isArray(compilerOpts)) {
      return {};
    }
    const co = compilerOpts as Record<string, unknown>;
    const baseUrl = typeof co.baseUrl === 'string' ? co.baseUrl : undefined;
    let paths: Record<string, string[]> | undefined;
    if (co.paths && typeof co.paths === 'object' && !Array.isArray(co.paths)) {
      const normalizedPaths: Record<string, string[]> = {};
      for (const [key, val] of Object.entries(co.paths as Record<string, unknown>)) {
        if (Array.isArray(val)) {
          const strings = val.filter((v): v is string => typeof v === 'string');
          if (strings.length > 0) {
            normalizedPaths[key] = strings;
          }
        }
      }
      if (Object.keys(normalizedPaths).length > 0) {
        paths = normalizedPaths;
      }
    }
    return { baseUrl, paths, compilerOptions: co };
  } catch {
    return {};
  }
}

function toRepoPath(sf: SourceFile): string {
  return sf.getFilePath().replace(/^\/+/, '');
}

function sliceLines(content: string, startLine: number, endLine: number): string {
  const lines = content.split('\n');
  const safeStart = Math.max(1, startLine);
  const safeEnd = Math.min(lines.length, Math.max(safeStart, endLine));
  return lines.slice(safeStart - 1, safeEnd).join('\n');
}

function isTestFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (/(^|\/)__tests__\//.test(lower)) {
    return true;
  }
  if (/\.(test|spec)\.[^/]+$/i.test(lower)) {
    return true;
  }
  return false;
}

function isLocalOrAliasedSpecifier(
  specifier: string,
  pathAliases: ReadonlyArray<string>,
): boolean {
  if (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier.startsWith('/')
  ) {
    return true;
  }
  for (const pattern of pathAliases) {
    const prefix = pattern.includes('*')
      ? pattern.slice(0, pattern.indexOf('*'))
      : pattern;
    if (prefix && specifier.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function resolveCandidateRepoPath(
  candidatePosix: string,
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
): SourceFile | null {
  const cleaned = path.posix.normalize(candidatePosix).replace(/^\/+/, '');
  if (!cleaned || cleaned === '.' || cleaned.startsWith('..')) {
    return null;
  }

  const exact = sfByRepoPath.get(cleaned);
  if (exact) return exact;

  const ext = path.posix.extname(cleaned).toLowerCase();
  if (ext && JS_EXTENSION_TO_TS_CANDIDATES[ext]) {
    const stem = cleaned.slice(0, -ext.length);
    for (const candidateExt of JS_EXTENSION_TO_TS_CANDIDATES[ext]) {
      const hit = sfByRepoPath.get(`${stem}${candidateExt}`);
      if (hit) return hit;
    }
  }

  for (const candidateExt of RESOLVE_EXTENSIONS) {
    const direct = sfByRepoPath.get(`${cleaned}${candidateExt}`);
    if (direct) return direct;
  }

  for (const candidateExt of RESOLVE_EXTENSIONS) {
    const idx = sfByRepoPath.get(`${cleaned}/index${candidateExt}`);
    if (idx) return idx;
  }

  return null;
}

function resolveModuleSpecifier(
  fromSf: SourceFile,
  specifier: string,
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
): SourceFile | null {
  if (!specifier) return null;

  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const fromDir = path.posix.dirname(toRepoPath(fromSf));
    const joined = path.posix.join(fromDir === '.' ? '' : fromDir, specifier);
    const resolved = resolveCandidateRepoPath(joined, sfByRepoPath);
    if (resolved) return resolved;
  } else if (specifier.startsWith('/')) {
    const resolved = resolveCandidateRepoPath(specifier.slice(1), sfByRepoPath);
    if (resolved) return resolved;
  } else if (tsConfig.paths) {
    const base = (tsConfig.baseUrl ?? '.').replace(/^\.\//, '').replace(/^\/+/, '');
    const sortedPatterns = Object.keys(tsConfig.paths).sort(
      (a, b) => b.length - a.length || compareAscii(a, b),
    );
    for (const pattern of sortedPatterns) {
      const starIdx = pattern.indexOf('*');
      if (starIdx === -1) {
        if (specifier === pattern) {
          for (const target of tsConfig.paths[pattern]) {
            const candidate = path.posix.join(base === '.' ? '' : base, target);
            const hit = resolveCandidateRepoPath(candidate, sfByRepoPath);
            if (hit) return hit;
          }
        }
      } else {
        const prefix = pattern.slice(0, starIdx);
        const suffix = pattern.slice(starIdx + 1);
        if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
          const matched = specifier.slice(
            prefix.length,
            specifier.length - suffix.length,
          );
          for (const target of tsConfig.paths[pattern]) {
            const replaced = target.replace('*', matched);
            const candidate = path.posix.join(base === '.' ? '' : base, replaced);
            const hit = resolveCandidateRepoPath(candidate, sfByRepoPath);
            if (hit) return hit;
          }
        }
      }
    }
  }

  return null;
}

interface ResolvedSymbolTarget {
  node: Node;
  symbolName: string | null;
}

function getSymbolLabel(node: Node): string | null {
  if (
    Node.isFunctionDeclaration(node) ||
    Node.isClassDeclaration(node) ||
    Node.isInterfaceDeclaration(node) ||
    Node.isTypeAliasDeclaration(node) ||
    Node.isEnumDeclaration(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node)
  ) {
    const name = node.getName();
    if (Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node)) {
      const cls = node.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      const clsName = cls?.getName();
      if (clsName && name) {
        return `${clsName}.${name}`;
      }
    }
    return name ?? null;
  }

  if (Node.isVariableStatement(node)) {
    const decl = node.getDeclarations()[0];
    return decl?.getName() ?? null;
  }

  if (Node.isVariableDeclaration(node)) {
    return node.getName();
  }

  if (Node.isPropertyDeclaration(node) || Node.isPropertyAssignment(node)) {
    return node.getName();
  }

  if (Node.isBinaryExpression(node)) {
    const left = node.getLeft().getText();
    return left.replace(/^(module\.exports\.?|exports\.)/, '') || left;
  }

  return null;
}

function normalizeDeclarationContainer(node: Node): Node {
  if (Node.isVariableDeclaration(node)) {
    const list = node.getParent();
    const stmt = list?.getParent();
    if (
      Node.isVariableDeclarationList(list) &&
      Node.isVariableStatement(stmt) &&
      list.getDeclarations().length === 1
    ) {
      return stmt;
    }
    return node;
  }

  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
    const parent = node.getParent();
    if (Node.isVariableDeclaration(parent)) {
      return normalizeDeclarationContainer(parent);
    }
    if (Node.isPropertyAssignment(parent) || Node.isBinaryExpression(parent)) {
      return parent;
    }
  }

  return node;
}

function findEnclosingSymbolForLine(
  sf: SourceFile,
  lineNumber: number,
): ResolvedSymbolTarget | null {
  const lineCount = sf.getEndLineNumber();
  if (lineNumber < 1 || lineNumber > lineCount) {
    return null;
  }

  const startPos = sf.compilerNode.getPositionOfLineAndCharacter(lineNumber - 1, 0);
  let targetPos = startPos;
  const text = sf.getFullText();
  while (targetPos < text.length && (text[targetPos] === ' ' || text[targetPos] === '\t')) {
    targetPos++;
  }

  const descendant = sf.getDescendantAtPos(targetPos) ?? sf.getDescendantAtPos(startPos);
  if (!descendant) {
    return null;
  }

  const chain: Node[] = [descendant, ...descendant.getAncestors()];
  for (const current of chain) {
    if (
      Node.isMethodDeclaration(current) ||
      Node.isGetAccessorDeclaration(current) ||
      Node.isSetAccessorDeclaration(current)
    ) {
      return { node: current, symbolName: getSymbolLabel(current) };
    }
    if (Node.isConstructorDeclaration(current)) {
      const cls = current.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      return {
        node: current,
        symbolName: cls?.getName() ? `${cls.getName()}.constructor` : 'constructor',
      };
    }
    if (Node.isFunctionDeclaration(current)) {
      return {
        node: current,
        symbolName: current.getName() ?? '<anonymous>',
      };
    }
    if (Node.isArrowFunction(current) || Node.isFunctionExpression(current)) {
      const container = normalizeDeclarationContainer(current);
      return {
        node: container,
        symbolName: getSymbolLabel(container) ?? '<anonymous>',
      };
    }
    if (Node.isPropertyDeclaration(current) || Node.isPropertyAssignment(current)) {
      const init = current.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
        return { node: current, symbolName: current.getName() };
      }
    }
    if (Node.isVariableStatement(current)) {
      const firstDecl = current.getDeclarations()[0];
      const init = firstDecl?.getInitializer();
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
        return { node: current, symbolName: firstDecl.getName() };
      }
    }
    if (Node.isBinaryExpression(current)) {
      const leftText = current.getLeft().getText();
      if (leftText.startsWith('exports.') || leftText.startsWith('module.exports')) {
        return { node: current, symbolName: getSymbolLabel(current) };
      }
    }
    if (
      Node.isClassDeclaration(current) ||
      Node.isInterfaceDeclaration(current) ||
      Node.isTypeAliasDeclaration(current) ||
      Node.isEnumDeclaration(current)
    ) {
      return { node: current, symbolName: getSymbolLabel(current) };
    }
  }

  return null;
}

function findExportedDeclarationInFile(
  sf: SourceFile,
  exportedName: string,
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
  visited = new Set<string>(),
): ResolvedSymbolTarget | null {
  const visitKey = `${toRepoPath(sf)}::${exportedName}`;
  if (visited.has(visitKey)) {
    return null;
  }
  visited.add(visitKey);

  // 1. Direct ESM exported declarations
  if (exportedName === 'default') {
    for (const fn of sf.getFunctions()) {
      if (fn.isDefaultExport()) {
        return { node: fn, symbolName: fn.getName() ?? 'default' };
      }
    }
    for (const cls of sf.getClasses()) {
      if (cls.isDefaultExport()) {
        return { node: cls, symbolName: cls.getName() ?? 'default' };
      }
    }
    const exportAssignments = sf.getExportAssignments();
    for (const ea of exportAssignments) {
      if (!ea.isExportEquals()) {
        const expr = ea.getExpression();
        if (Node.isIdentifier(expr)) {
          const local = resolveLocalDeclarationByName(sf, expr.getText());
          if (local) return local;
        }
        return { node: ea, symbolName: 'default' };
      }
    }
  }

  const namedFunctions = sf.getFunctions().filter((f) => f.isExported() && f.getName() === exportedName);
  if (namedFunctions[0]) {
    return { node: namedFunctions[0], symbolName: exportedName };
  }

  const namedClasses = sf.getClasses().filter((c) => c.isExported() && c.getName() === exportedName);
  if (namedClasses[0]) {
    return { node: namedClasses[0], symbolName: exportedName };
  }

  for (const iface of sf.getInterfaces()) {
    if (iface.isExported() && iface.getName() === exportedName) {
      return { node: iface, symbolName: exportedName };
    }
  }

  for (const ta of sf.getTypeAliases()) {
    if (ta.isExported() && ta.getName() === exportedName) {
      return { node: ta, symbolName: exportedName };
    }
  }

  for (const en of sf.getEnums()) {
    if (en.isExported() && en.getName() === exportedName) {
      return { node: en, symbolName: exportedName };
    }
  }

  for (const vs of sf.getVariableStatements()) {
    if (!vs.isExported()) continue;
    for (const decl of vs.getDeclarations()) {
      if (decl.getName() === exportedName) {
        return {
          node: normalizeDeclarationContainer(decl),
          symbolName: exportedName,
        };
      }
    }
  }

  // 2. Named ExportDeclarations (local export or re-export from another module)
  const exportDecls = sf.getExportDeclarations();
  for (const exportDecl of exportDecls) {
    const modSpec = exportDecl.getModuleSpecifierValue();
    const targetSf = modSpec
      ? resolveModuleSpecifier(sf, modSpec, sfByRepoPath, tsConfig)
      : null;

    for (const spec of exportDecl.getNamedExports()) {
      const aliasOrName = spec.getAliasNode()?.getText() ?? spec.getName();
      if (aliasOrName !== exportedName) continue;

      const sourceName = spec.getName();
      if (targetSf) {
        const reexported = findExportedDeclarationInFile(
          targetSf,
          sourceName,
          sfByRepoPath,
          tsConfig,
          visited,
        );
        if (reexported) return reexported;
      } else {
        const local = resolveLocalDeclarationByName(sf, sourceName);
        if (local) return local;
      }
    }

    // Namespace re-export: export * as ns from './sub'
    const nsExport = exportDecl.getNamespaceExport();
    if (nsExport && nsExport.getName() === exportedName && targetSf) {
      return { node: targetSf, symbolName: exportedName };
    }
  }

  // 3. Star re-exports: export * from './sub'
  for (const exportDecl of exportDecls) {
    if (!exportDecl.getNamespaceExport() && exportDecl.getNamedExports().length === 0) {
      const modSpec = exportDecl.getModuleSpecifierValue();
      if (!modSpec) continue;
      const targetSf = resolveModuleSpecifier(sf, modSpec, sfByRepoPath, tsConfig);
      if (!targetSf) continue;

      const found = findExportedDeclarationInFile(
        targetSf,
        exportedName,
        sfByRepoPath,
        tsConfig,
        visited,
      );
      if (found) return found;
    }
  }

  // 4. CommonJS exports: exports.foo = ... or module.exports = { foo }
  for (const bin of sf.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    if (bin.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;
    const leftText = bin.getLeft().getText();
    const right = bin.getRight();

    if (leftText === `exports.${exportedName}` || leftText === `module.exports.${exportedName}`) {
      if (Node.isIdentifier(right)) {
        const local = resolveLocalDeclarationByName(sf, right.getText());
        if (local) return local;
      }
      return { node: bin, symbolName: exportedName };
    }

    if (leftText === 'module.exports') {
      if (Node.isIdentifier(right) && exportedName === 'default') {
        const local = resolveLocalDeclarationByName(sf, right.getText());
        if (local) return local;
      }
      if (Node.isObjectLiteralExpression(right)) {
        const prop = right.getProperty(exportedName);
        if (prop) {
          if (Node.isShorthandPropertyAssignment(prop)) {
            const local = resolveLocalDeclarationByName(sf, prop.getName());
            if (local) return local;
          }
          if (Node.isPropertyAssignment(prop)) {
            const init = prop.getInitializer();
            if (init && Node.isIdentifier(init)) {
              const local = resolveLocalDeclarationByName(sf, init.getText());
              if (local) return local;
            }
            return { node: prop, symbolName: exportedName };
          }
        }
      }
    }
  }

  return null;
}

function resolveLocalDeclarationByName(
  sf: SourceFile,
  name: string,
): ResolvedSymbolTarget | null {
  const fn = sf.getFunction(name);
  if (fn) return { node: fn, symbolName: name };
  const cls = sf.getClass(name);
  if (cls) return { node: cls, symbolName: name };
  const iface = sf.getInterface(name);
  if (iface) return { node: iface, symbolName: name };
  const ta = sf.getTypeAlias(name);
  if (ta) return { node: ta, symbolName: name };
  const en = sf.getEnum(name);
  if (en) return { node: en, symbolName: name };
  const varDecl = sf.getVariableDeclaration(name);
  if (varDecl) {
    return { node: normalizeDeclarationContainer(varDecl), symbolName: name };
  }
  return null;
}

function getAllExportsOfFile(
  sf: SourceFile,
): Array<{ name: string; node: Node }> {
  const out: Array<{ name: string; node: Node }> = [];
  for (const fn of sf.getFunctions()) {
    if (fn.isExported() && fn.getName()) {
      out.push({ name: fn.getName()!, node: fn });
    }
  }
  for (const cls of sf.getClasses()) {
    if (cls.isExported() && cls.getName()) {
      out.push({ name: cls.getName()!, node: cls });
    }
  }
  for (const vs of sf.getVariableStatements()) {
    if (!vs.isExported()) continue;
    for (const decl of vs.getDeclarations()) {
      out.push({ name: decl.getName(), node: decl });
    }
  }
  return out;
}

function findDirectImportDefinitions(
  changedSf: SourceFile,
  changedScopes: readonly Node[],
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
): ResolvedSymbolTarget[] {
  const referencedIdentifiers = new Set<string>();
  for (const scope of changedScopes) {
    for (const ident of scope.getDescendantsOfKind(SyntaxKind.Identifier)) {
      referencedIdentifiers.add(ident.getText());
    }
  }

  const results: ResolvedSymbolTarget[] = [];
  const seenKeys = new Set<string>();
  const addResult = (target: ResolvedSymbolTarget | null) => {
    if (!target || Node.isSourceFile(target.node)) return;
    const targetSf = target.node.getSourceFile();
    const key = `${toRepoPath(targetSf)}:${target.node.getStartLineNumber()}-${target.node.getEndLineNumber()}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push(target);
    }
  };

  // 1. ESM ImportDeclarations
  for (const imp of changedSf.getImportDeclarations()) {
    const spec = imp.getModuleSpecifierValue();
    const targetSf = resolveModuleSpecifier(changedSf, spec, sfByRepoPath, tsConfig);
    if (!targetSf) continue;

    const defaultImport = imp.getDefaultImport();
    if (
      defaultImport &&
      (referencedIdentifiers.size === 0 ||
        referencedIdentifiers.has(defaultImport.getText()))
    ) {
      addResult(
        findExportedDeclarationInFile(targetSf, 'default', sfByRepoPath, tsConfig),
      );
    }

    for (const named of imp.getNamedImports()) {
      const localName = named.getAliasNode()?.getText() ?? named.getName();
      const importedName = named.getName();
      if (
        referencedIdentifiers.size === 0 ||
        referencedIdentifiers.has(localName)
      ) {
        const resolved = findExportedDeclarationInFile(
          targetSf,
          importedName,
          sfByRepoPath,
          tsConfig,
        );
        if (resolved) {
          addResult(resolved);
        }
      }
    }

    const nsImport = imp.getNamespaceImport();
    if (
      nsImport &&
      (referencedIdentifiers.size === 0 ||
        referencedIdentifiers.has(nsImport.getText()))
    ) {
      const nsName = nsImport.getText();
      // Find member accesses like nsName.foo
      const memberNames = new Set<string>();
      for (const scope of changedScopes) {
        for (const propAccess of scope.getDescendantsOfKind(
          SyntaxKind.PropertyAccessExpression,
        )) {
          if (propAccess.getExpression().getText() === nsName) {
            memberNames.add(propAccess.getName());
          }
        }
      }
      if (memberNames.size > 0) {
        for (const member of Array.from(memberNames).sort(compareAscii)) {
          addResult(
            findExportedDeclarationInFile(targetSf, member, sfByRepoPath, tsConfig),
          );
        }
      } else {
        for (const exp of getAllExportsOfFile(targetSf)) {
          addResult({ node: normalizeDeclarationContainer(exp.node), symbolName: exp.name });
        }
      }
    }
  }

  // 2. CommonJS require('./...') declarations
  for (const call of changedSf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'require') continue;
    const args = call.getArguments();
    if (args.length !== 1) continue;
    const arg = args[0];
    if (!Node.isStringLiteral(arg) && !Node.isNoSubstitutionTemplateLiteral(arg)) {
      continue;
    }

    const spec = arg.getLiteralValue();
    const targetSf = resolveModuleSpecifier(changedSf, spec, sfByRepoPath, tsConfig);
    if (!targetSf) continue;

    const varDecl = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    if (varDecl) {
      const nameNode = varDecl.getNameNode();
      if (Node.isObjectBindingPattern(nameNode)) {
        for (const elem of nameNode.getElements()) {
          const propName = elem.getPropertyNameNode()?.getText() ?? elem.getName();
          const localName = elem.getName();
          if (
            referencedIdentifiers.size === 0 ||
            referencedIdentifiers.has(localName)
          ) {
            addResult(
              findExportedDeclarationInFile(
                targetSf,
                propName,
                sfByRepoPath,
                tsConfig,
              ),
            );
          }
        }
      } else if (Node.isIdentifier(nameNode)) {
        const localName = nameNode.getText();
        if (
          referencedIdentifiers.size === 0 ||
          referencedIdentifiers.has(localName)
        ) {
          const memberNames = new Set<string>();
          for (const scope of changedScopes) {
            for (const propAccess of scope.getDescendantsOfKind(
              SyntaxKind.PropertyAccessExpression,
            )) {
              if (propAccess.getExpression().getText() === localName) {
                memberNames.add(propAccess.getName());
              }
            }
          }
          if (memberNames.size > 0) {
            for (const member of Array.from(memberNames).sort(compareAscii)) {
              addResult(
                findExportedDeclarationInFile(
                  targetSf,
                  member,
                  sfByRepoPath,
                  tsConfig,
                ),
              );
            }
          } else {
            const defExp = findExportedDeclarationInFile(
              targetSf,
              'default',
              sfByRepoPath,
              tsConfig,
            );
            if (defExp) {
              addResult(defExp);
            } else {
              for (const exp of getAllExportsOfFile(targetSf)) {
                addResult({ node: normalizeDeclarationContainer(exp.node), symbolName: exp.name });
              }
            }
          }
        }
      }
    }
  }

  return results.sort((a, b) => {
    const pA = toRepoPath(a.node.getSourceFile());
    const pB = toRepoPath(b.node.getSourceFile());
    return (
      compareAscii(pA, pB) ||
      a.node.getStartLineNumber() - b.node.getStartLineNumber()
    );
  });
}

function collectUnresolvedForFile(
  sf: SourceFile,
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
): ContextUnresolvedItem[] {
  const repoPath = toRepoPath(sf);
  const pathAliases = tsConfig.paths ? Object.keys(tsConfig.paths) : [];
  const items: ContextUnresolvedItem[] = [];
  const seen = new Set<string>();

  const pushItem = (specifier: string, reason: string) => {
    const key = `${repoPath}::${specifier}::${reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      items.push({ path: repoPath, specifier, reason });
    }
  };

  for (const imp of sf.getImportDeclarations()) {
    const spec = imp.getModuleSpecifierValue();
    if (isLocalOrAliasedSpecifier(spec, pathAliases)) {
      const resolved = resolveModuleSpecifier(sf, spec, sfByRepoPath, tsConfig);
      if (!resolved) {
        pushItem(spec, 'Unresolved local module import');
      }
    }
  }

  for (const exp of sf.getExportDeclarations()) {
    const spec = exp.getModuleSpecifierValue();
    if (spec && isLocalOrAliasedSpecifier(spec, pathAliases)) {
      const resolved = resolveModuleSpecifier(sf, spec, sfByRepoPath, tsConfig);
      if (!resolved) {
        pushItem(spec, 'Unresolved local re-export');
      }
    }
  }

  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression();
    if (expr.getKind() === SyntaxKind.ImportKeyword) {
      const arg = call.getArguments()[0];
      if (arg && (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))) {
        const spec = arg.getLiteralValue();
        if (isLocalOrAliasedSpecifier(spec, pathAliases)) {
          const resolved = resolveModuleSpecifier(sf, spec, sfByRepoPath, tsConfig);
          if (!resolved) {
            pushItem(spec, 'Dynamic import target could not be resolved');
          }
        }
      } else {
        pushItem(call.getText(), 'Dynamic import cannot be statically resolved');
      }
    } else if (expr.getText() === 'require') {
      const arg = call.getArguments()[0];
      if (!arg || (!Node.isStringLiteral(arg) && !Node.isNoSubstitutionTemplateLiteral(arg))) {
        pushItem(call.getText(), 'Dynamic require cannot be statically resolved');
      } else {
        const spec = arg.getLiteralValue();
        if (isLocalOrAliasedSpecifier(spec, pathAliases)) {
          const resolved = resolveModuleSpecifier(sf, spec, sfByRepoPath, tsConfig);
          if (!resolved) {
            pushItem(spec, 'Unresolved local require module');
          }
        }
      }
    }
  }

  return items;
}

interface ExportedChangedSymbol {
  name: string;
  sourceFile: SourceFile;
  identifierNode?: Node;
}

function getChangedExportedSymbols(
  sf: SourceFile,
  changedLines: ReadonlySet<number>,
): ExportedChangedSymbol[] {
  const results: ExportedChangedSymbol[] = [];
  const seen = new Set<string>();

  const overlapsChanged = (node: Node): boolean => {
    const start = node.getStartLineNumber();
    const end = node.getEndLineNumber();
    for (const ln of changedLines) {
      if (ln >= start && ln <= end) {
        return true;
      }
    }
    return false;
  };

  const add = (name: string, identifierNode?: Node) => {
    if (!seen.has(name)) {
      seen.add(name);
      results.push({ name, sourceFile: sf, identifierNode });
    }
  };

  for (const fn of sf.getFunctions()) {
    const name = fn.getName();
    if (name && (fn.isExported() || hasLocalExportFor(sf, name)) && overlapsChanged(fn)) {
      add(name, fn.getNameNode() ?? undefined);
    }
  }

  for (const cls of sf.getClasses()) {
    const name = cls.getName();
    if (name && (cls.isExported() || hasLocalExportFor(sf, name)) && overlapsChanged(cls)) {
      add(name, cls.getNameNode() ?? undefined);
    }
  }

  for (const vs of sf.getVariableStatements()) {
    for (const decl of vs.getDeclarations()) {
      const name = decl.getName();
      if ((vs.isExported() || hasLocalExportFor(sf, name)) && overlapsChanged(vs)) {
        add(name, decl.getNameNode());
      }
    }
  }

  // CommonJS exports
  for (const bin of sf.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    if (bin.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;
    if (!overlapsChanged(bin)) continue;
    const leftText = bin.getLeft().getText();
    const match = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(leftText);
    if (match) {
      add(match[1]);
    }
  }

  return results.sort((a, b) => compareAscii(a.name, b.name));
}

function hasLocalExportFor(sf: SourceFile, name: string): boolean {
  for (const expDecl of sf.getExportDeclarations()) {
    if (expDecl.getModuleSpecifierValue()) continue;
    for (const spec of expDecl.getNamedExports()) {
      if (spec.getName() === name) return true;
    }
  }
  for (const bin of sf.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    if (bin.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;
    const leftText = bin.getLeft().getText();
    if (leftText === 'module.exports') {
      const right = bin.getRight();
      if (Node.isObjectLiteralExpression(right) && right.getProperty(name)) {
        return true;
      }
      if (Node.isIdentifier(right) && right.getText() === name) {
        return true;
      }
    } else if (
      leftText === `exports.${name}` ||
      leftText === `module.exports.${name}`
    ) {
      if (bin.getRight().getText() === name) {
        return true;
      }
    }
  }
  return false;
}

function fileImportsOrReexports(
  candidateSf: SourceFile,
  targetSf: SourceFile,
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
  symbolNames: ReadonlySet<string>,
): { importedNames: Map<string, string>; importsTarget: boolean } {
  const importedNames = new Map<string, string>(); // localName -> exportedName
  let importsTarget = false;
  const targetPath = toRepoPath(targetSf);

  for (const imp of candidateSf.getImportDeclarations()) {
    const resolved = resolveModuleSpecifier(
      candidateSf,
      imp.getModuleSpecifierValue(),
      sfByRepoPath,
      tsConfig,
    );
    if (!resolved) continue;

    const resolvedPath = toRepoPath(resolved);
    if (resolvedPath === targetPath) {
      importsTarget = true;
      const def = imp.getDefaultImport();
      if (def) importedNames.set(def.getText(), 'default');
      for (const named of imp.getNamedImports()) {
        const local = named.getAliasNode()?.getText() ?? named.getName();
        importedNames.set(local, named.getName());
      }
      const ns = imp.getNamespaceImport();
      if (ns) importedNames.set(ns.getText(), '*');
    } else {
      // Check if candidate imports a barrel file that re-exports one of the symbols from targetSf
      for (const named of imp.getNamedImports()) {
        const local = named.getAliasNode()?.getText() ?? named.getName();
        const exported = named.getName();
        if (symbolNames.has(exported)) {
          const finalTarget = findExportedDeclarationInFile(
            resolved,
            exported,
            sfByRepoPath,
            tsConfig,
          );
          if (finalTarget && toRepoPath(finalTarget.node.getSourceFile()) === targetPath) {
            importsTarget = true;
            importedNames.set(local, exported);
          }
        }
      }
    }
  }

  // CommonJS require(...)
  for (const call of candidateSf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'require') continue;
    const arg = call.getArguments()[0];
    if (!arg || (!Node.isStringLiteral(arg) && !Node.isNoSubstitutionTemplateLiteral(arg))) {
      continue;
    }
    const resolved = resolveModuleSpecifier(
      candidateSf,
      arg.getLiteralValue(),
      sfByRepoPath,
      tsConfig,
    );
    if (!resolved || toRepoPath(resolved) !== targetPath) continue;
    importsTarget = true;

    const varDecl = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    if (varDecl) {
      const nameNode = varDecl.getNameNode();
      if (Node.isObjectBindingPattern(nameNode)) {
        for (const elem of nameNode.getElements()) {
          const prop = elem.getPropertyNameNode()?.getText() ?? elem.getName();
          importedNames.set(elem.getName(), prop);
        }
      } else if (Node.isIdentifier(nameNode)) {
        importedNames.set(nameNode.getText(), '*');
      }
    }
  }

  return { importedNames, importsTarget };
}

function findCallersForExportedSymbol(
  exported: ExportedChangedSymbol,
  allNonTestFiles: readonly SourceFile[],
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
  maxCallers: number,
): ContextSnippet[] {
  const candidates: Array<{
    path: string;
    startLine: number;
    endLine: number;
    symbol: string | null;
    content: string;
  }> = [];
  const seen = new Set<string>();
  const targetPath = toRepoPath(exported.sourceFile);
  const symbolSet = new Set([exported.name]);

  for (const sf of allNonTestFiles) {
    const sfPath = toRepoPath(sf);
    if (sfPath === targetPath) continue;

    const { importedNames, importsTarget } = fileImportsOrReexports(
      sf,
      exported.sourceFile,
      sfByRepoPath,
      tsConfig,
      symbolSet,
    );
    if (!importsTarget) continue;

    const localAliases = new Set<string>();
    const nsAliases = new Set<string>();
    for (const [local, orig] of importedNames.entries()) {
      if (orig === exported.name) {
        localAliases.add(local);
      } else if (orig === '*') {
        nsAliases.add(local);
      }
    }

    if (localAliases.size === 0 && nsAliases.size === 0) {
      continue;
    }

    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression();
      let matches = false;

      if (Node.isIdentifier(expr) && localAliases.has(expr.getText())) {
        matches = true;
      } else if (Node.isPropertyAccessExpression(expr)) {
        const objText = expr.getExpression().getText();
        if (nsAliases.has(objText) && expr.getName() === exported.name) {
          matches = true;
        }
      }

      if (!matches) continue;

      const line = call.getStartLineNumber();
      const enclosing = findEnclosingSymbolForLine(sf, line);
      const startLine = enclosing ? enclosing.node.getStartLineNumber() : line;
      const endLine = enclosing ? enclosing.node.getEndLineNumber() : call.getEndLineNumber();
      const key = `${sfPath}:${startLine}-${endLine}`;
      if (seen.has(key)) continue;
      seen.add(key);

      candidates.push({
        path: sfPath,
        startLine,
        endLine,
        symbol: enclosing?.symbolName ?? `${exported.name} caller`,
        content: sliceLines(sf.getFullText(), startLine, endLine),
      });
    }

    // Also handle NewExpression (e.g. class instantiation)
    for (const newExpr of sf.getDescendantsOfKind(SyntaxKind.NewExpression)) {
      const expr = newExpr.getExpression();
      const matches =
        (Node.isIdentifier(expr) && localAliases.has(expr.getText())) ||
        (Node.isPropertyAccessExpression(expr) &&
          nsAliases.has(expr.getExpression().getText()) &&
          expr.getName() === exported.name);
      if (!matches) continue;

      const line = newExpr.getStartLineNumber();
      const enclosing = findEnclosingSymbolForLine(sf, line);
      const startLine = enclosing ? enclosing.node.getStartLineNumber() : line;
      const endLine = enclosing ? enclosing.node.getEndLineNumber() : newExpr.getEndLineNumber();
      const key = `${sfPath}:${startLine}-${endLine}`;
      if (seen.has(key)) continue;
      seen.add(key);

      candidates.push({
        path: sfPath,
        startLine,
        endLine,
        symbol: enclosing?.symbolName ?? `${exported.name} instantiation`,
        content: sliceLines(sf.getFullText(), startLine, endLine),
      });
    }
  }

  return candidates
    .sort((a, b) => compareAscii(a.path, b.path) || a.startLine - b.startLine)
    .slice(0, maxCallers)
    .map((c) => ({
      ...c,
      reason: 'caller' as const,
    }));
}

function getFileStemWithoutTestSuffix(filePath: string): string {
  const base = path.posix.basename(filePath).toLowerCase();
  return base
    .replace(/\.(test|spec)\.[^.]+$/i, '')
    .replace(/\.[^.]+$/i, '');
}

function findRelatedTestFiles(
  changedFiles: readonly ParsedChangedFile[],
  allTestFiles: readonly SourceFile[],
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
  maxTests: number,
): SourceFile[] {
  const changedSfs: SourceFile[] = [];
  const changedStems = new Set<string>();
  for (const cf of changedFiles) {
    const sf = sfByRepoPath.get(cf.filename);
    if (sf) changedSfs.push(sf);
    changedStems.add(getFileStemWithoutTestSuffix(cf.filename));
  }

  const matched: SourceFile[] = [];
  for (const testSf of allTestFiles) {
    const testPath = toRepoPath(testSf);
    let related = false;

    for (const changedSf of changedSfs) {
      const { importsTarget } = fileImportsOrReexports(
        testSf,
        changedSf,
        sfByRepoPath,
        tsConfig,
        new Set(),
      );
      if (importsTarget) {
        related = true;
        break;
      }
    }

    if (!related) {
      const testStem = getFileStemWithoutTestSuffix(testPath);
      if (testStem && changedStems.has(testStem)) {
        related = true;
      }
    }

    if (related) {
      matched.push(testSf);
    }
  }

  return matched
    .sort((a, b) => compareAscii(toRepoPath(a), toRepoPath(b)))
    .slice(0, maxTests);
}

function isConfigRelevant(
  configPath: string,
  configContent: string,
  changedFiles: readonly ParsedChangedFile[],
  prFiles: readonly PullRequestFile[],
  sfByRepoPath: ReadonlyMap<string, SourceFile>,
  tsConfig: ParsedTsConfigInfo,
): boolean {
  if (prFiles.some((f) => f.filename === configPath)) {
    return true;
  }

  const lower = path.posix.basename(configPath).toLowerCase();
  if (lower.startsWith('tsconfig')) {
    const aliases = tsConfig.paths ? Object.keys(tsConfig.paths) : [];
    if (aliases.length > 0) {
      for (const cf of changedFiles) {
        const sf = sfByRepoPath.get(cf.filename);
        if (!sf) continue;
        for (const imp of sf.getImportDeclarations()) {
          if (isLocalOrAliasedSpecifier(imp.getModuleSpecifierValue(), aliases)) {
            if (!imp.getModuleSpecifierValue().startsWith('.')) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  if (lower === 'package.json') {
    try {
      const pkg = JSON.parse(configContent) as Record<string, unknown>;
      const isModule = pkg.type === 'module';
      if (
        isModule &&
        changedFiles.some((cf) => /\.(js|cjs|mjs)$/i.test(cf.filename))
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function buildContextPackage(input: BuildContextInput): ContextPackage {
  const effectiveLimits = { ...CONTEXT_LIMITS, ...input.limits };
  const diffResult = parsePullRequestDiff(input.prFiles, effectiveLimits);
  const notes: string[] = [
    ...(input.archiveNotes ?? []),
    ...diffResult.notes,
  ];
  let truncated = Boolean(input.archiveTruncated || diffResult.truncated);

  const rootTsConfig = parseTsConfigInfo(input.sourceFiles.get('tsconfig.json'));
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
      allowJs: true,
      checkJs: false,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      baseUrl: rootTsConfig.baseUrl
        ? `/${rootTsConfig.baseUrl.replace(/^\.\//, '').replace(/^\/+/, '')}`
        : '/',
      ...(rootTsConfig.paths ? { paths: rootTsConfig.paths } : {}),
    },
  });

  const sfByRepoPath = new Map<string, SourceFile>();
  const configFiles = new Map<string, string>();
  const sortedSourcePaths = Array.from(input.sourceFiles.keys()).sort(compareAscii);

  for (const repoPath of sortedSourcePaths) {
    const content = input.sourceFiles.get(repoPath)!;
    if (isTsJsFile(repoPath)) {
      const sf = project.createSourceFile(`/${repoPath}`, content, {
        overwrite: true,
      });
      sfByRepoPath.set(repoPath, sf);
    } else if (
      repoPath.toLowerCase().endsWith('package.json') ||
      /^tsconfig([^/]*)\.json$/i.test(path.posix.basename(repoPath))
    ) {
      configFiles.set(repoPath, content);
    }
  }

  const allTestFiles: SourceFile[] = [];
  const allNonTestFiles: SourceFile[] = [];
  for (const repoPath of Array.from(sfByRepoPath.keys()).sort(compareAscii)) {
    const sf = sfByRepoPath.get(repoPath)!;
    if (isTestFilePath(repoPath)) {
      allTestFiles.push(sf);
    } else {
      allNonTestFiles.push(sf);
    }
  }

  const skippedSet = new Set(input.skippedLargeFiles ?? []);
  const unresolved: ContextUnresolvedItem[] = [];
  const unresolvedKeys = new Set<string>();
  const addUnresolved = (item: ContextUnresolvedItem) => {
    const key = `${item.path}::${item.specifier}::${item.reason}`;
    if (!unresolvedKeys.has(key)) {
      unresolvedKeys.add(key);
      unresolved.push(item);
    }
  };

  // Priority buckets
  const diffSnippets: ContextSnippet[] = [];
  const enclosingSnippets: ContextSnippet[] = [];
  const importSnippets: ContextSnippet[] = [];
  const callerSnippets: ContextSnippet[] = [];
  const testSnippets: ContextSnippet[] = [];
  const configSnippets: ContextSnippet[] = [];

  const seenRangeByReason = new Set<string>();
  const seenSharedSnippetKey = new Set<string>();

  for (const changed of diffResult.changedFiles) {
    // 1. Diff hunks
    for (const hunk of changed.hunks) {
      const diffKey = `diff_hunk::${changed.filename}:${hunk.startLine}-${hunk.endLine}:${hunk.header}`;
      if (!seenRangeByReason.has(diffKey)) {
        seenRangeByReason.add(diffKey);
        diffSnippets.push({
          path: changed.filename,
          startLine: hunk.startLine,
          endLine: hunk.endLine,
          symbol: null,
          reason: 'diff_hunk',
          content: hunk.rawText,
        });
      }
    }

    if (changed.status === 'removed') {
      continue;
    }

    const sf = sfByRepoPath.get(changed.filename);
    if (!sf) {
      const reason = skippedSet.has(changed.filename)
        ? 'Changed file exceeded the 300 KB per-file size limit'
        : 'Changed file missing from head source archive';
      addUnresolved({
        path: changed.filename,
        specifier: changed.filename,
        reason,
      });
      notes.push(`${changed.filename}: ${reason}.`);
      continue;
    }

    // Collect unresolved imports / dynamic imports inside changed file
    for (const item of collectUnresolvedForFile(sf, sfByRepoPath, rootTsConfig)) {
      addUnresolved(item);
    }

    // 2. Enclosing symbols for changed lines
    const changedLineNumbers = new Set<number>();
    const changedScopes: Node[] = [];
    for (const hunk of changed.hunks) {
      for (const ln of hunk.rightChangedLines) {
        changedLineNumbers.add(ln);
        const enclosing = findEnclosingSymbolForLine(sf, ln);
        if (enclosing) {
          changedScopes.push(enclosing.node);
          const startLine = enclosing.node.getStartLineNumber();
          const endLine = enclosing.node.getEndLineNumber();
          const key = `enclosing_symbol::${changed.filename}:${startLine}-${endLine}`;
          if (!seenRangeByReason.has(key)) {
            seenRangeByReason.add(key);
            enclosingSnippets.push({
              path: changed.filename,
              startLine,
              endLine,
              symbol: enclosing.symbolName,
              reason: 'enclosing_symbol',
              content: sliceLines(sf.getFullText(), startLine, endLine),
            });
          }
        }
      }
    }

    // 3. Direct import definitions used by changed scopes
    const scopesToInspect = changedScopes.length > 0 ? changedScopes : [sf];
    const directDefs = findDirectImportDefinitions(
      sf,
      scopesToInspect,
      sfByRepoPath,
      rootTsConfig,
    );
    for (const def of directDefs) {
      const defPath = toRepoPath(def.node.getSourceFile());
      const startLine = def.node.getStartLineNumber();
      const endLine = def.node.getEndLineNumber();
      const sharedKey = `${defPath}:${startLine}-${endLine}`;
      if (!seenSharedSnippetKey.has(sharedKey)) {
        seenSharedSnippetKey.add(sharedKey);
        importSnippets.push({
          path: defPath,
          startLine,
          endLine,
          symbol: def.symbolName,
          reason: 'direct_import',
          content: sliceLines(def.node.getSourceFile().getFullText(), startLine, endLine),
        });
      }
    }

    // 4. Callers of changed exported symbols (max 5 per exported symbol)
    const exportedChanged = getChangedExportedSymbols(sf, changedLineNumbers);
    for (const exp of exportedChanged) {
      const callers = findCallersForExportedSymbol(
        exp,
        allNonTestFiles,
        sfByRepoPath,
        rootTsConfig,
        effectiveLimits.MAX_CALLERS_PER_SYMBOL,
      );
      for (const caller of callers) {
        const sharedKey = `${caller.path}:${caller.startLine}-${caller.endLine}`;
        if (!seenSharedSnippetKey.has(sharedKey)) {
          seenSharedSnippetKey.add(sharedKey);
          callerSnippets.push(caller);
        }
      }
    }
  }

  // 5. Related tests (max 3 files)
  const relatedTests = findRelatedTestFiles(
    diffResult.changedFiles,
    allTestFiles,
    sfByRepoPath,
    rootTsConfig,
    effectiveLimits.MAX_RELATED_TESTS,
  );
  for (const testSf of relatedTests) {
    const testPath = toRepoPath(testSf);
    const endLine = Math.max(1, testSf.getEndLineNumber());
    testSnippets.push({
      path: testPath,
      startLine: 1,
      endLine,
      symbol: path.posix.basename(testPath),
      reason: 'related_test',
      content: testSf.getFullText(),
    });
  }

  // 6. Relevant config only if it affects the change
  for (const configPath of Array.from(configFiles.keys()).sort(compareAscii)) {
    const configContent = configFiles.get(configPath)!;
    if (
      isConfigRelevant(
        configPath,
        configContent,
        diffResult.changedFiles,
        input.prFiles,
        sfByRepoPath,
        rootTsConfig,
      )
    ) {
      const lines = configContent.split('\n').length;
      configSnippets.push({
        path: configPath,
        startLine: 1,
        endLine: Math.max(1, lines),
        symbol: path.posix.basename(configPath),
        reason: 'config',
        content: configContent,
      });
    }
  }

  // Deterministic ordering within each priority bucket (already deterministic, enforce sort)
  const sortBucket = (list: ContextSnippet[]): ContextSnippet[] =>
    [...list].sort(
      (a, b) =>
        compareAscii(a.path, b.path) ||
        a.startLine - b.startLine ||
        a.endLine - b.endLine ||
        compareAscii(a.symbol ?? '', b.symbol ?? ''),
    );

  const orderedCandidates: ContextSnippet[] = [
    ...sortBucket(diffSnippets),
    ...sortBucket(enclosingSnippets),
    ...sortBucket(importSnippets),
    ...sortBucket(callerSnippets),
    ...sortBucket(testSnippets),
    ...sortBucket(configSnippets),
  ];

  // Enforce MAX_CONTEXT_CHARS strictly in priority order
  const finalSnippets: ContextSnippet[] = [];
  let contextChars = 0;

  for (const snippet of orderedCandidates) {
    const len = snippet.content.length;
    if (contextChars + len <= effectiveLimits.MAX_CONTEXT_CHARS) {
      finalSnippets.push(snippet);
      contextChars += len;
      continue;
    }

    truncated = true;
    const remaining = effectiveLimits.MAX_CONTEXT_CHARS - contextChars;
    if (snippet.reason === 'diff_hunk' && remaining >= 200) {
      const marker = '\n... [truncated]';
      const sliced = snippet.content.slice(0, Math.max(0, remaining - marker.length)) + marker;
      finalSnippets.push({
        ...snippet,
        content: sliced,
      });
      contextChars += sliced.length;
    }
    break;
  }

  if (
    truncated &&
    !notes.some((n) => n.includes('120,000') || n.includes('limit'))
  ) {
    notes.push(
      `Context size exceeded the ${effectiveLimits.MAX_CONTEXT_CHARS.toLocaleString('en-US')}-character limit; lower-priority snippets were omitted.`,
    );
  } else if (
    orderedCandidates.length > finalSnippets.length &&
    !notes.some((n) => n.includes('character limit'))
  ) {
    notes.push(
      `Context size exceeded the ${effectiveLimits.MAX_CONTEXT_CHARS.toLocaleString('en-US')}-character limit; lower-priority snippets were omitted.`,
    );
  }

  const sortedUnresolved = [...unresolved].sort(
    (a, b) =>
      compareAscii(a.path, b.path) ||
      compareAscii(a.specifier, b.specifier) ||
      compareAscii(a.reason, b.reason),
  );

  const uniqueNotes = Array.from(new Set(notes));

  return {
    snippets: finalSnippets,
    unresolved: sortedUnresolved,
    notes: uniqueNotes,
    truncated,
    filesAnalyzed: diffResult.changedFiles.length,
    totalFiles: diffResult.totalFiles,
    changedTsJsFiles: diffResult.changedTsJsFiles,
    sourceFilesLoaded: input.sourceFiles.size,
    contextChars,
    tokenEstimate: Math.ceil(contextChars / 4),
  };
}

export type { SnippetReason };
