import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function copyExtensionAssets(outDirName: string, manifestFile: string): Plugin {
  return {
    name: 'splicy-copy-manifest',
    closeBundle() {
      const distDir = resolve(__dirname, outDirName);
      mkdirSync(distDir, { recursive: true });
      copyFileSync(resolve(__dirname, manifestFile), resolve(distDir, 'manifest.json'));

      const iconsSrc = resolve(__dirname, 'public/icons');
      const iconsDst = resolve(distDir, 'icons');
      if (existsSync(iconsSrc)) {
        mkdirSync(iconsDst, { recursive: true });
        for (const file of readdirSync(iconsSrc)) {
          copyFileSync(resolve(iconsSrc, file), resolve(iconsDst, file));
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const isFirefox = mode === 'firefox' || process.env.SPLICY_BROWSER === 'firefox';
  const outDir = isFirefox ? 'dist-firefox' : 'dist';
  const manifestFile = isFirefox ? 'manifest.firefox.json' : 'manifest.json';

  return {
    base: './',
    plugins: [react(), tailwindcss(), copyExtensionAssets(outDir, manifestFile)],
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        input: {
          sidepanel: resolve(__dirname, 'sidepanel.html'),
          background: resolve(__dirname, 'src/background.ts'),
        },
        output: {
          entryFileNames: (chunkInfo) =>
            chunkInfo.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
