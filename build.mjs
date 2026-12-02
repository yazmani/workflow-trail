import { cpSync, mkdirSync } from 'node:fs';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const common = { bundle: true, minify: !watch, sourcemap: watch ? 'inline' : false, logLevel: 'info' };
const configs = [
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', external: ['vscode'] },
  { ...common, entryPoints: ['src/worker.ts'], outfile: 'dist/worker.js', platform: 'node', format: 'cjs' },
  {
    ...common,
    entryPoints: { webview: 'src/webview/run/main.tsx', sidebar: 'src/webview/sidebar/main.tsx' },
    outdir: 'dist',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.woff2': 'file' },
    assetNames: 'fonts/[name]-[hash]',
  },
];

mkdirSync('dist/fonts', { recursive: true });
cpSync('node_modules/@fontsource-variable/inter/LICENSE', 'dist/fonts/Inter-LICENSE.txt');
cpSync('node_modules/@fontsource/ibm-plex-mono/LICENSE', 'dist/fonts/IBMPlexMono-LICENSE.txt');

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}
