import fs from 'node:fs';
import path from 'node:path';

/**
 * Deterministic, dependency-free repo walker.
 * - only descends into source files with .ts/.tsx/.js/.jsx/.mjs/.cjs extensions
 * - skips node_modules/.git/dist/build/.next/coverage directories
 * - skips any file larger than 1MB (minified bundles are noise for a topology scan)
 * Returns paths relative to `root`, POSIX-style, sorted.
 */

const SCANNABLE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage']);
const MAX_BYTES = 1_000_000;

export function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (rel: string): void => {
    const abs = path.join(root, rel);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(root, childRel);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        visit(childRel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SCANNABLE.has(path.extname(entry.name))) continue;
      let size = 0;
      try {
        size = fs.statSync(childAbs).size;
      } catch {
        continue;
      }
      if (size > MAX_BYTES) continue;
      out.push(childRel);
    }
  };
  visit('');
  return out.sort();
}
