import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractSourceFilesFromTarball } from '../server/modules/context-engine/archive.ts';
import { buildContextPackage } from '../server/modules/context-engine/engine.ts';
import { CONTEXT_LIMITS } from '../server/modules/context-engine/limits.ts';
import { toReviewCoverage } from '../server/modules/context-engine/types.ts';
import type { PullRequestFile } from '../server/modules/github/github.app.ts';

function createTarGz(files: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const [entryPath, content] of Object.entries(files)) {
    const body = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entryPath, 0, Math.min(entryPath.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.floor(1_700_000_000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(' ', 148, 156, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i];
    }
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);

    if (body.length > 0) {
      const paddedLen = Math.ceil(body.length / 512) * 512;
      const bodyBlock = Buffer.alloc(paddedLen, 0);
      body.copy(bodyBlock);
      blocks.push(bodyBlock);
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function makeSourceMap(files: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(files));
}

describe('tarball source extractor', () => {
  it('filters supported extensions, strips GitHub root dir, skips node_modules/dist/minified/>300KB, and rejects traversal', async () => {
    const oversized = 'x'.repeat(CONTEXT_LIMITS.MAX_FILE_BYTES + 10);
    const tarGz = createTarGz({
      'acme-repo-sha1/src/app.ts': 'export const ok = 1;',
      'acme-repo-sha1/package.json': '{"name":"acme","type":"module"}',
      'acme-repo-sha1/tsconfig.json': '{"compilerOptions":{"strict":true}}',
      'acme-repo-sha1/node_modules/pkg/index.js': 'export const skip = true;',
      'acme-repo-sha1/dist/bundle.js': 'export const skipDist = true;',
      'acme-repo-sha1/src/vendor.min.js': 'console.log(1);',
      'acme-repo-sha1/src/huge.ts': oversized,
      'acme-repo-sha1/README.md': '# ignore markdown',
      'acme-repo-sha1/../../etc/passwd': 'bad',
    });

    const result = await extractSourceFilesFromTarball(tarGz, {
      stripTopLevelDir: true,
    });

    expect(Array.from(result.files.keys())).toEqual([
      'package.json',
      'src/app.ts',
      'tsconfig.json',
    ]);
    expect(result.skippedLargeFiles).toEqual(['src/huge.ts']);
    expect(result.truncated).toBe(false);
  });

  it('marks truncated when archive exceeds 25 MB compressed limit', async () => {
    const largeBuffer = new Uint8Array(CONTEXT_LIMITS.MAX_ARCHIVE_BYTES + 1);
    const result = await extractSourceFilesFromTarball(largeBuffer);
    expect(result.truncated).toBe(true);
    expect(result.files.size).toBe(0);
    expect(result.notes.some((n) => n.includes('25 MB limit'))).toBe(true);
  });
});

describe('context engine (ts-morph, deterministic, no LLM)', () => {
  it('1. extracts enclosing symbol for a changed function', () => {
    const sourceFiles = makeSourceMap({
      'src/orders.ts': [
        'export function untouchedHelper() {',
        '  return 42;',
        '}',
        '',
        'export function calculateTotal(price: number, taxRate: number): number {',
        '  const tax = price * taxRate;',
        '  return price + tax;',
        '}',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/orders.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: [
          '@@ -5,4 +5,4 @@ export function calculateTotal(price: number, taxRate: number): number {',
          ' export function calculateTotal(price: number, taxRate: number): number {',
          '-  const tax = price * 0.1;',
          '+  const tax = price * taxRate;',
          '   return price + tax;',
        ].join('\n'),
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    const enclosing = pkg.snippets.find(
      (s) => s.reason === 'enclosing_symbol' && s.path === 'src/orders.ts',
    );
    expect(enclosing).toBeDefined();
    expect(enclosing?.symbol).toBe('calculateTotal');
    expect(enclosing?.startLine).toBe(5);
    expect(enclosing?.endLine).toBe(8);
    expect(enclosing?.content).toContain('const tax = price * taxRate;');

    // Sanitized coverage drops raw content
    const coverage = toReviewCoverage(pkg);
    expect(coverage.snippets?.every((ref) => !('content' in ref))).toBe(true);
  });

  it('2. resolves aliased imports and tsconfig path aliases', () => {
    const sourceFiles = makeSourceMap({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '@/*': ['src/*'],
          },
        },
      }),
      'src/pricing.ts': [
        'export function computeDiscountedPrice(amount: number, pct: number): number {',
        '  return amount - amount * pct;',
        '}',
      ].join('\n'),
      'src/checkout.ts': [
        "import { computeDiscountedPrice as calcDiscount } from '@/pricing';",
        '',
        'export function checkoutAmount(raw: number): number {',
        '  return calcDiscount(raw, 0.15);',
        '}',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/checkout.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -3,3 +3,3 @@\n export function checkoutAmount(raw: number): number {\n-  return calcDiscount(raw, 0.1);\n+  return calcDiscount(raw, 0.15);\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    const direct = pkg.snippets.find(
      (s) =>
        s.reason === 'direct_import' &&
        s.path === 'src/pricing.ts' &&
        s.symbol === 'computeDiscountedPrice',
    );
    expect(direct).toBeDefined();
    expect(direct?.content).toContain('return amount - amount * pct;');
    expect(pkg.snippets.some((s) => s.reason === 'config' && s.path === 'tsconfig.json')).toBe(
      true,
    );
  });

  it('3. resolves through barrel re-exports (named alias and export *)', () => {
    const sourceFiles = makeSourceMap({
      'src/internal/tax.ts': [
        'export function computeVat(subtotal: number): number {',
        '  return subtotal * 0.2;',
        '}',
      ].join('\n'),
      'src/internal/shipping.ts': [
        'export function flatShipping(): number {',
        '  return 10;',
        '}',
      ].join('\n'),
      'src/barrel.ts': [
        "export { computeVat as getVat } from './internal/tax';",
        "export * from './internal/shipping';",
      ].join('\n'),
      'src/invoice.ts': [
        "import { getVat, flatShipping } from './barrel';",
        '',
        'export function totalInvoice(subtotal: number): number {',
        '  return subtotal + getVat(subtotal) + flatShipping();',
        '}',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/invoice.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -3,3 +3,3 @@\n export function totalInvoice(subtotal: number): number {\n-  return subtotal;\n+  return subtotal + getVat(subtotal) + flatShipping();\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    const vatDef = pkg.snippets.find(
      (s) => s.reason === 'direct_import' && s.path === 'src/internal/tax.ts',
    );
    const shippingDef = pkg.snippets.find(
      (s) => s.reason === 'direct_import' && s.path === 'src/internal/shipping.ts',
    );
    expect(vatDef?.symbol).toBe('computeVat');
    expect(shippingDef?.symbol).toBe('flatShipping');
  });

  it('4. retrieves callers in other files and caps callers at 5 per exported symbol', () => {
    const files: Record<string, string> = {
      'src/format.ts': [
        'export function formatCurrency(cents: number): string {',
        '  return `$${(cents / 100).toFixed(2)}`;',
        '}',
      ].join('\n'),
    };

    for (let i = 1; i <= 7; i++) {
      files[`src/caller${i}.ts`] = [
        "import { formatCurrency } from './format';",
        `export function renderLine${i}(amount: number) {`,
        '  return formatCurrency(amount);',
        '}',
      ].join('\n');
    }

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/format.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -1,3 +1,3 @@\n export function formatCurrency(cents: number): string {\n-  return String(cents);\n+  return `$${(cents / 100).toFixed(2)}`;\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles: makeSourceMap(files) });
    const callers = pkg.snippets.filter((s) => s.reason === 'caller');

    expect(callers).toHaveLength(CONTEXT_LIMITS.MAX_CALLERS_PER_SYMBOL);
    expect(callers.map((c) => c.path)).toEqual([
      'src/caller1.ts',
      'src/caller2.ts',
      'src/caller3.ts',
      'src/caller4.ts',
      'src/caller5.ts',
    ]);
  });

  it('5. retrieves related test files up to a maximum of 3', () => {
    const files: Record<string, string> = {
      'src/validator.ts': [
        'export function isPositive(n: number): boolean {',
        '  return n > 0;',
        '}',
      ].join('\n'),
      'tests/unrelated.test.ts': 'export const ok = true;',
      'tests/validator.a.test.ts': "import { isPositive } from '../src/validator';\nisPositive(1);",
      'tests/validator.b.spec.ts': "import { isPositive } from '../src/validator';\nisPositive(2);",
      'tests/validator.c.test.ts': "import { isPositive } from '../src/validator';\nisPositive(3);",
      'tests/validator.d.test.ts': "import { isPositive } from '../src/validator';\nisPositive(4);",
    };

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/validator.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -1,3 +1,3 @@\n export function isPositive(n: number): boolean {\n-  return n >= 0;\n+  return n > 0;\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles: makeSourceMap(files) });
    const tests = pkg.snippets.filter((s) => s.reason === 'related_test');

    expect(tests).toHaveLength(CONTEXT_LIMITS.MAX_RELATED_TESTS);
    expect(tests.map((t) => t.path)).toEqual([
      'tests/validator.a.test.ts',
      'tests/validator.b.spec.ts',
      'tests/validator.c.test.ts',
    ]);
  });

  it('6. handles missing changed files and unresolved local imports without crashing', () => {
    const sourceFiles = makeSourceMap({
      'src/consumer.ts': [
        "import { ghostFn } from './ghost';",
        'export function run() {',
        '  return ghostFn();',
        '}',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/consumer.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -2,3 +2,3 @@\n export function run() {\n-  return 1;\n+  return ghostFn();\n }',
      },
      {
        filename: 'src/absent.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        changes: 1,
        patch: '@@ -1,1 +1,2 @@\n+export const y = 2;',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    expect(pkg.unresolved).toEqual([
      {
        path: 'src/absent.ts',
        specifier: 'src/absent.ts',
        reason: 'Changed file missing from head source archive',
      },
      {
        path: 'src/consumer.ts',
        specifier: './ghost',
        reason: 'Unresolved local module import',
      },
    ]);
    expect(pkg.notes.some((n) => n.includes('src/absent.ts'))).toBe(true);
  });

  it('7. reports dynamic imports as unresolved', () => {
    const sourceFiles = makeSourceMap({
      'src/loader.ts': [
        'export async function loadPlugin(name: string) {',
        '  const mod = await import(`./plugins/${name}`);',
        '  return mod.default;',
        '}',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/loader.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -1,4 +1,4 @@\n export async function loadPlugin(name: string) {\n-  return null;\n+  const mod = await import(`./plugins/${name}`);\n   return mod.default;\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    expect(pkg.unresolved).toContainEqual({
      path: 'src/loader.ts',
      specifier: 'import(`./plugins/${name}`)',
      reason: 'Dynamic import cannot be statically resolved',
    });
  });

  it('8. marks oversize repositories (>30 changed TS/JS files or >120k context chars or >1500 source files) as truncated with clear coverage notes', async () => {
    // 8a. > 30 changed TS/JS files
    const manyPrFiles: PullRequestFile[] = [];
    const manySourceFiles: Record<string, string> = {};
    for (let i = 1; i <= 35; i++) {
      const filename = `src/f${String(i).padStart(2, '0')}.ts`;
      manySourceFiles[filename] = `export function fn${i}() { return ${i}; }`;
      manyPrFiles.push({
        filename,
        status: 'modified',
        additions: i,
        deletions: 0,
        changes: i,
        patch: `@@ -1,1 +1,1 @@\n-export function fn${i}() { return 0; }\n+export function fn${i}() { return ${i}; }`,
      });
    }

    const tooManyFilesPkg = buildContextPackage({
      prFiles: manyPrFiles,
      sourceFiles: makeSourceMap(manySourceFiles),
    });
    expect(tooManyFilesPkg.truncated).toBe(true);
    expect(tooManyFilesPkg.filesAnalyzed).toBe(CONTEXT_LIMITS.MAX_CHANGED_TS_JS_FILES);
    expect(tooManyFilesPkg.changedTsJsFiles).toBe(35);
    expect(tooManyFilesPkg.notes.some((n) => n.includes('30-file limit'))).toBe(true);

    // 8b. > 120,000 context characters
    const largeBody = `  const pad = '${'a'.repeat(45_000)}';\n`;
    const bigFiles = makeSourceMap({
      'src/big1.ts': `export function big1() {\n${largeBody}  return 1;\n}`,
      'src/big2.ts': `export function big2() {\n${largeBody}  return 2;\n}`,
      'src/big3.ts': `export function big3() {\n${largeBody}  return 3;\n}`,
    });
    const bigPrFiles: PullRequestFile[] = ['src/big1.ts', 'src/big2.ts', 'src/big3.ts'].map(
      (filename) => ({
        filename,
        status: 'modified',
        additions: 1,
        deletions: 0,
        changes: 1,
        patch: `@@ -1,3 +1,3 @@\n+  return 9;`,
      }),
    );

    const charLimitedPkg = buildContextPackage({
      prFiles: bigPrFiles,
      sourceFiles: bigFiles,
    });
    expect(charLimitedPkg.truncated).toBe(true);
    expect(charLimitedPkg.contextChars).toBeLessThanOrEqual(
      CONTEXT_LIMITS.MAX_CONTEXT_CHARS,
    );
    expect(charLimitedPkg.notes.some((n) => n.includes('120,000-character limit'))).toBe(
      true,
    );

    // 8c. > 1,500 source files in archive
    const archiveEntries: Record<string, string> = {};
    for (let i = 0; i < CONTEXT_LIMITS.MAX_SOURCE_FILES + 5; i++) {
      archiveEntries[`src/m${i}.ts`] = `export const v${i} = ${i};`;
    }
    const bigTarGz = createTarGz(archiveEntries);
    const extracted = await extractSourceFilesFromTarball(bigTarGz);
    expect(extracted.truncated).toBe(true);
    expect(extracted.sourceFilesLoaded).toBe(CONTEXT_LIMITS.MAX_SOURCE_FILES);
    expect(extracted.notes.some((n) => n.includes('1500-file limit'))).toBe(true);
  });

  it('9. produces identical deterministic output across two runs', () => {
    const sourceFiles = makeSourceMap({
      'src/zeta.ts': [
        "import { alphaHelper } from './alpha';",
        'export function runZeta(x: number) {',
        '  return alphaHelper(x);',
        '}',
      ].join('\n'),
      'src/alpha.ts': [
        'export function alphaHelper(v: number) {',
        '  return v * 2;',
        '}',
      ].join('\n'),
      'tests/zeta.test.ts': "import { runZeta } from '../src/zeta';\nrunZeta(3);",
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/zeta.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -2,3 +2,3 @@\n export function runZeta(x: number) {\n-  return x;\n+  return alphaHelper(x);\n }',
      },
    ];

    const run1 = buildContextPackage({ prFiles, sourceFiles });
    const run2 = buildContextPackage({ prFiles, sourceFiles });

    expect(run1).toEqual(run2);
  });

  it('10. analyzes JavaScript files (ESM and CommonJS require/exports)', () => {
    const sourceFiles = makeSourceMap({
      'package.json': JSON.stringify({ name: 'js-app', type: 'commonjs' }),
      'src/math.js': [
        'function multiply(a, b) {',
        '  return a * b;',
        '}',
        'module.exports = { multiply };',
      ].join('\n'),
      'src/cart.js': [
        "const { multiply } = require('./math');",
        '',
        'function lineTotal(qty, unitPrice) {',
        '  return multiply(qty, unitPrice);',
        '}',
        '',
        'module.exports = { lineTotal };',
      ].join('\n'),
      'src/invoice.js': [
        "const { lineTotal } = require('./cart');",
        'function buildReceipt() {',
        '  return lineTotal(2, 50);',
        '}',
        'module.exports = { buildReceipt };',
      ].join('\n'),
      'tests/cart.test.js': [
        "const { lineTotal } = require('../src/cart');",
        'lineTotal(1, 10);',
      ].join('\n'),
    });

    const prFiles: PullRequestFile[] = [
      {
        filename: 'src/cart.js',
        status: 'modified',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -3,3 +3,3 @@\n function lineTotal(qty, unitPrice) {\n-  return qty;\n+  return multiply(qty, unitPrice);\n }',
      },
    ];

    const pkg = buildContextPackage({ prFiles, sourceFiles });

    expect(
      pkg.snippets.some(
        (s) =>
          s.reason === 'enclosing_symbol' &&
          s.path === 'src/cart.js' &&
          s.symbol === 'lineTotal',
      ),
    ).toBe(true);
    expect(
      pkg.snippets.some(
        (s) =>
          s.reason === 'direct_import' &&
          s.path === 'src/math.js' &&
          s.symbol === 'multiply',
      ),
    ).toBe(true);
    expect(
      pkg.snippets.some(
        (s) =>
          s.reason === 'caller' &&
          s.path === 'src/invoice.js' &&
          s.symbol === 'buildReceipt',
      ),
    ).toBe(true);
    expect(
      pkg.snippets.some(
        (s) => s.reason === 'related_test' && s.path === 'tests/cart.test.js',
      ),
    ).toBe(true);
  });
});
