import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { build, context } from 'esbuild';

/** @import { BuildOptions, Plugin } from 'esbuild' */

const dev = process.argv.includes('--dev');
const preview = process.argv.includes('--serve');
const host = '127.0.0.1';
// eslint-disable-next-line n/no-process-env -- PORT is the CLI override used by Playwright
const port = Number(process.env['PORT'] ?? 3333);

const pages = ['index.html', 'style.css', 'converter.js', 'lib/converter.js', 'lib/profiles.js', 'lib/native.js'];
const files = new Set(pages.map((file) => path.resolve(file)));
const reload = "<script>new EventSource('/esbuild').addEventListener('change', () => location.reload());</script>";

// Copy the app as native modules. Making these files entry points also lets
// esbuild watch changes to HTML, CSS and JS outside the vendor import graph.
/** @type {Plugin} */
const copyApp = {
  name: 'copy-app',
  setup (builder) {
    builder.onLoad({ filter: /\.(?:html|css|js)$/ }, async ({ path: file }) => {
      if (!files.has(file)) return;
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- restricted to the entry points above
      let contents = await readFile(file, 'utf8');
      if (dev && file === path.resolve('index.html')) {
        contents = contents.replace('</body>', reload + '</body>');
      }
      return { contents, loader: 'copy', watchFiles: [file] };
    });
  },
};

/** @type {BuildOptions} */
const options = {
  entryPoints: [
    ...pages.map((file) => ({ 'in': file, out: file.replace(/\.[^.]+$/, '') })),
    { 'in': 'scripts/vendor.js', out: 'vendor' },
  ],
  outdir: 'dist',
  plugins: [copyApp],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: !dev,
  logLevel: 'info',
};

if (preview) {
  // Smoke-test only the on-disk files that Pages will receive.
  const server = await context({ write: false, logLevel: 'info' });
  await server.serve({ host, port, servedir: 'dist' });
} else if (dev) {
  const server = await context({ ...options, write: false });
  await server.watch();
  await server.serve({ host, port });
} else {
  await build(options);
}
