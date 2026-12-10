import { defineConfig } from 'vite';

const backend = process.env.CRAFT_BACKEND ?? 'http://127.0.0.1:8080';
const proxy = {
  '/ws': { target: backend, ws: true },
  '/api/skin/': { target: backend },
};

export default defineConfig({
  base: './',
  server: { proxy },
  preview: { proxy },
  build: {
    minify: 'oxc',
    cssMinify: 'lightningcss',
  },
});
